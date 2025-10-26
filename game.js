import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { 
    BLOCK_HEIGHT, 
    ORIGINAL_BLOCK_SIZE,
    createBlock, 
    resizeBlock, 
    createOverhang, 
    shatterBlock,
    removeObject,
    createPlatformWithHole,
    PLATFORM_SIZE
} from './game-objects.js';

export class Game {
    constructor(scene, world, defaultMaterial, camera, callbacks, audioManager) {
        this.scene = scene;
        this.world = world;
        this.defaultMaterial = defaultMaterial;
        this.camera = camera;
        this.callbacks = callbacks;
        this.audioManager = audioManager;

        this.stack = []; // Stores reference size/position for slicing
        this.fallingBlocks = []; // Stores dynamic blocks (dropped slices and overhangs)
        this.staticObstacles = []; // Blocks that missed the hole and landed on the platform
        this.platformBodies = [];
        this.scoreSensorBody = null;
        this.activeBlock = null;
        this.gameState = 'loading';
        this.perfectStreak = 0;
        this.goldenStreak = 0;
        this.isGoldenMode = false;
        this.replayRecorder = null;
        this.score = 0;
        this.gameOverAnimation = {
            active: false,
            startTime: 0,
            duration: 1500, // ms
            initialCamera: { y: 0, top: 0, lookAtY: 0 },
            targetCamera: { y: 0, top: 0, lookAtY: 0 }
        };

        this.setupPhysics();
    }
    
    setupPhysics() {
        // Setup collision listener for scoring
        this.world.addEventListener('beginContact', this.handleCollision.bind(this));
    }
    
    handleCollision(event) {
        const bodyA = event.bodyA;
        const bodyB = event.bodyB;
        
        let dynamicBody = null;
        let sensorBody = null;
        
        // Find which body is dynamic (Group 1) and which is the sensor (Group 4)
        if (bodyA.collisionFilterGroup === 1 && bodyB.collisionFilterGroup === 4) {
            dynamicBody = bodyA;
            sensorBody = bodyB;
        } else if (bodyA.collisionFilterGroup === 4 && bodyB.collisionFilterGroup === 1) {
            dynamicBody = bodyB;
            sensorBody = bodyA;
        }

        if (dynamicBody && sensorBody) {
            this.handleScore(dynamicBody);
        }
    }

    handleScore(body) {
        const block = this.fallingBlocks.find(b => b.body === body);
        if (block && !block.isScored) {
            block.isScored = true;
            this.score++;
            this.callbacks.onScoreUpdate(this.score);
            this.audioManager.playSound('place', 0.8); // Reuse placement sound for scoring

            // Clean up the scored block immediately
            setTimeout(() => {
                removeObject(this.scene, this.world, block);
                this.fallingBlocks = this.fallingBlocks.filter(b => b !== block);
            }, 500);
        }
    }
    
    handleObstacleLanding(body) {
        if (this.gameState !== 'playing') return false;
        
        let blockIndex = this.fallingBlocks.findIndex(b => b.body === body);
        let block = blockIndex > -1 ? this.fallingBlocks[blockIndex] : null;
        
        if (block && block.type !== 'obstacle') {
            
            // If it's a small overhang, shatter it immediately upon settling.
            if (block.type === 'overhang' || block.width < ORIGINAL_BLOCK_SIZE * 0.5) {
                const particles = shatterBlock(block, this.scene, this.world);
                this.fallingBlocks.push(...particles);
                removeObject(this.scene, this.world, block);
                this.fallingBlocks.splice(blockIndex, 1);
                return true; // Block handled and removed from falling list
            }
            
            // Large blocks/main drops become static obstacles and trigger game over.
            
            // Transition block to static obstacle
            this.fallingBlocks.splice(blockIndex, 1);
            
            // Change physics properties to make it a static obstacle (Group 2)
            block.body.mass = 0;
            block.body.updateMassProperties();
            block.body.collisionFilterGroup = 2; // Static Obstacle
            block.body.collisionFilterMask = 1; // Only collides with new falling blocks
            
            block.type = 'obstacle';
            this.staticObstacles.push(block);
            
            // Visual feedback for becoming an obstacle (e.g., color change)
            block.mesh.material.color.set(0xCC3333); // Red color for danger/obstacle
            
            this.gameOver();
            return true; // Block handled
        }
        return false;
    }

    start(replayRecorder) {
        this.replayRecorder = replayRecorder;
        
        // Setup the initial platform and score sensor
        const { platforms, scoreSensor } = createPlatformWithHole(this.scene, this.world, this.defaultMaterial);
        this.platformBodies = platforms.map(p => p.body);
        this.scoreSensorBody = scoreSensor;
        
        // Initial reference block size. Position is always 0, 0, 0 for target alignment.
        this.stack = [{ width: ORIGINAL_BLOCK_SIZE, depth: ORIGINAL_BLOCK_SIZE, mesh: { position: { x: 0, z: 0 } } }];
        
        this.spawnNewBlock();
        this.gameState = 'playing';
        this.callbacks.onScoreUpdate(this.score);
        
        // Set initial camera view
        this.camera.position.set(4, 4, 4);
        this.camera.lookAt(0, 0, 0);
    }

    restart() {
        [...this.fallingBlocks, ...this.staticObstacles].forEach(o => removeObject(this.scene, this.world, o));
        this.platformBodies.forEach(b => this.world.removeBody(b));
        if (this.scoreSensorBody) this.world.removeBody(this.scoreSensorBody);
        if (this.activeBlock) {
            this.scene.remove(this.activeBlock);
            this.activeBlock.geometry.dispose();
            this.activeBlock.material.dispose();
            this.activeBlock = null;
        }

        this.stack = [];
        this.fallingBlocks = [];
        this.staticObstacles = [];
        this.score = 0;
        this.perfectStreak = 0;
        this.goldenStreak = 0;
        this.isGoldenMode = false;
        this.callbacks.onStreakUpdate(0, false);
        this.replayRecorder = null;

        this.camera.position.set(4, 4, 4);
        this.camera.lookAt(0, 0, 0);
    }

    getState() {
        return this.gameState;
    }

    getScore() {
        return this.score;
    }

    getReplayRecorder() {
        return this.replayRecorder;
    }

    onPointerDown() {
        if (this.gameState === 'playing') {
            this.placeBlock();
        }
    }

    addBlock(x, z, width, depth, type, initialY) {
        const block = createBlock({
            x, z, width, depth, type,
            stack: this.stack,
            isGoldenMode: this.isGoldenMode,
            initialY
        });
        
        if (type === 'active') {
            this.activeBlock = block.mesh;
            this.scene.add(this.activeBlock);
        } else if (type === 'dropped' || type === 'active_falling' || type === 'overhang') {
            this.scene.add(block.mesh);
            if(block.body) {
                block.body.material = this.defaultMaterial;
                this.world.addBody(block.body);
            }
            this.fallingBlocks.push({ ...block, type, spawnTime: Date.now(), isScored: false });
        }
        // 'obstacle' type blocks are handled in createPlatformWithHole or handleObstacleLanding
    }

    spawnNewBlock() {
        if (this.stack.length === 0) return;
        // Use the reference block size
        const prevBlock = this.stack[this.stack.length - 1]; 
        
        // Direction always alternates for horizontal movement
        const direction = this.stack.length % 2 === 1 ? 'z' : 'x';
        const newWidth = prevBlock.width;
        const newDepth = prevBlock.depth;

        // Blocks always spawn outside the platform boundary (at -2 or 2)
        const SPAWN_POS = 2.5; 
        const x = direction === 'x' ? -SPAWN_POS : prevBlock.mesh.position.x;
        const z = direction === 'z' ? -SPAWN_POS : prevBlock.mesh.position.z;

        this.addBlock(x, z, newWidth, newDepth, 'active');
        this.activeBlock.userData.direction = direction;
        // Speed slightly increases with score progression (stack length proxy)
        this.activeBlock.userData.speed = 0.03 + this.stack.length * 0.0015;
    }

    placeBlock() {
        if (!this.activeBlock) return;

        const prevBlock = this.stack[this.stack.length - 1];
        const direction = this.activeBlock.userData.direction;

        let overlap, overhangSide;
        let refWidth = prevBlock.width;
        let refDepth = prevBlock.depth;

        // We redefine the target as the ideal center block (0, 0, 0) with dimensions from `prevBlock`.

        if (direction === 'x') {
            const activePos = this.activeBlock.position.x;
            const prevPos = 0; // Target center X is 0
            overlap = refWidth - Math.abs(activePos - prevPos);
            overhangSide = activePos > prevPos ? 1 : -1;
            
            // newWidth is the overlap (the size of the dropped piece)
            refWidth = overlap; 
        } else {
            const activePos = this.activeBlock.position.z;
            const prevPos = 0; // Target center Z is 0
            overlap = refDepth - Math.abs(activePos - prevPos);
            overhangSide = activePos > prevPos ? 1 : -1;
            
            // newDepth is the overlap (the size of the dropped piece)
            refDepth = overlap; 
        }

        if (overlap <= 0) {
            this.resetStreaks();
            this.gameOver();
            return;
        }

        // Perfect hit tolerance: within 5% of original size
        const isPerfect = (direction === 'x' && refWidth >= prevBlock.width * 0.95) ||
                          (direction === 'z' && refDepth >= prevBlock.depth * 0.95);

        let droppedX = direction === 'x' ? (this.activeBlock.position.x + 0) / 2 : 0;
        let droppedZ = direction === 'z' ? (this.activeBlock.position.z + 0) / 2 : 0;
        
        if (isPerfect) {
            droppedX = 0;
            droppedZ = 0;
            refWidth = prevBlock.width;
            refDepth = prevBlock.depth;
        }


        // 1. Create the dropped central piece
        this.scene.remove(this.activeBlock);
        
        this.addBlock(droppedX, droppedZ, refWidth, refDepth, 'dropped', this.activeBlock.position.y);
        const droppedBlock = this.fallingBlocks[this.fallingBlocks.length - 1];
        
        // Give it an initial downward velocity to prevent bouncing on spawn.
        if (droppedBlock.body) {
             droppedBlock.body.velocity.set(0, -2, 0);
             droppedBlock.type = 'dropped';
        }


        // 2. Create the overhang piece(s)
        if (!isPerfect) {
            const overhang = createOverhang({
                scene: this.scene, world: this.world, activeBlock: this.activeBlock,
                newX: droppedX, newZ: droppedZ, newWidth: prevBlock.width, newDepth: prevBlock.depth,
                overlap, overhangSide, defaultMaterial: this.defaultMaterial
            });
            if (overhang) this.fallingBlocks.push(overhang);
        }
        
        // 3. Handle streak and update reference size
        this.handleStreak(isPerfect);

        if (isPerfect && this.isGoldenMode) {
             // Grow the reference size
             resizeBlock(prevBlock, prevBlock.width * 1.05, prevBlock.depth * 1.05, this.world, this.defaultMaterial);
        } else if (!isPerfect) {
            // Shrink the reference size
            resizeBlock(prevBlock, refWidth, refDepth, this.world, this.defaultMaterial);
        }

        this.activeBlock = null;
        
        this.audioManager.playSound('place', 0.8);
        this.spawnNewBlock();
    }
    
    handleStreak(isPerfect) {
        if (isPerfect) {
            let currentStreakCount;
            if (this.isGoldenMode) {
                this.goldenStreak++;
                currentStreakCount = this.goldenStreak;
                if (this.goldenStreak >= 5) {
                    this.resetStreaks();
                }
            } else {
                this.perfectStreak++;
                currentStreakCount = this.perfectStreak;
                if (this.perfectStreak >= 5) {
                    this.perfectStreak = 0;
                    this.isGoldenMode = true;
                }
            }
            this.callbacks.onStreakUpdate(currentStreakCount, this.isGoldenMode, true);
        } else {
            this.resetStreaks();
        }
    }

    resetStreaks() {
        this.perfectStreak = 0;
        this.goldenStreak = 0;
        this.isGoldenMode = false;
        this.callbacks.onStreakUpdate(0, false, false);
    }

    gameOver() {
        if (this.gameState === 'gameover') return;

        this.gameState = 'gameover';
        this.audioManager.playSound('fail');
        this.resetStreaks();

        // If active block exists, drop it without slicing
        if (this.activeBlock) {
            const { width, depth } = this.stack[0]; // Use current target dimensions
            
            // The active block falls as a whole piece now
            this.addBlock(this.activeBlock.position.x, this.activeBlock.position.z, width, depth, 'active_falling', this.activeBlock.position.y);
            
            const fallingBlock = this.fallingBlocks[this.fallingBlocks.length - 1];
            if (fallingBlock.body) {
                // Apply current speed as initial lateral velocity
                const speed = this.activeBlock.userData.speed;
                const direction = this.activeBlock.userData.direction;
                const sign = speed > 0 ? 1 : -1;
                if (direction === 'x') {
                    fallingBlock.body.velocity.set(sign * 5, -1, 0); // Side velocity applied based on direction
                } else {
                    fallingBlock.body.velocity.set(0, -1, sign * 5);
                }
            }
            
            this.scene.remove(this.activeBlock);
            this.activeBlock.geometry.dispose();
            this.activeBlock.material.dispose();
            this.activeBlock = null;
        }

        const score = this.getScore();
        // Camera smoothly pans down to show the failed state/platform
        this.gameOverAnimation.active = true;
        this.gameOverAnimation.startTime = Date.now();
        this.gameOverAnimation.initialCamera.y = this.camera.position.y;
        this.gameOverAnimation.initialCamera.top = this.camera.top;
        
        const currentTargetY = 0; // Target is always the platform level
        
        this.gameOverAnimation.targetCamera.top = PLATFORM_SIZE / 2 * 1.1; 
        this.gameOverAnimation.targetCamera.y = currentTargetY + PLATFORM_SIZE * 0.8;
        this.gameOverAnimation.targetCamera.lookAtY = currentTargetY;

        setTimeout(() => {
            this.gameOverAnimation.active = false;
            this.callbacks.onGameOver(score);
        }, this.gameOverAnimation.duration + 500); 
    }

    update() {
        if (this.gameState === 'playing' && this.activeBlock) {
            this.updateActiveBlock();
        }
        if (this.gameState === 'gameover' && this.gameOverAnimation.active) {
            this.updateGameOverAnimation();
        }
        this.updateFallingBlocks();
    }

    updateActiveBlock() {
        const speed = this.activeBlock.userData.speed;
        const direction = this.activeBlock.userData.direction;
        const SPAWN_POS = 2.5;

        if (direction === 'x') {
            this.activeBlock.position.x += speed;
            if (this.activeBlock.position.x > SPAWN_POS || this.activeBlock.position.x < -SPAWN_POS) {
                this.activeBlock.userData.speed *= -1;
            }
        } else {
            this.activeBlock.position.z += speed;
            if (this.activeBlock.position.z > SPAWN_POS || this.activeBlock.position.z < -SPAWN_POS) {
                this.activeBlock.userData.speed *= -1;
            }
        }

        // Keep camera focused on the area of action (around y=6)
        const targetCameraY = 3;
        this.camera.position.y += (targetCameraY - this.camera.position.y) * 0.1;
        this.camera.lookAt(0, 0, 0); // Always look at center
    }

    updateGameOverAnimation() {
        const elapsed = Date.now() - this.gameOverAnimation.startTime;
        let progress = elapsed / this.gameOverAnimation.duration;
        progress = Math.min(progress, 1);
        // Ease out quint
        progress = 1 - Math.pow(1 - progress, 5);

        const { initialCamera, targetCamera } = this.gameOverAnimation;
        
        // Interpolate camera position
        const newY = initialCamera.y + (targetCamera.y - initialCamera.y) * progress;
        this.camera.position.y = newY;

        // Interpolate lookAt
        const newLookAtY = initialCamera.lookAtY + (targetCamera.lookAtY - initialCamera.lookAtY) * progress;
        this.camera.lookAt(0, newLookAtY, 0);

        // Interpolate frustum size (zoom)
        const newTop = initialCamera.top + (targetCamera.top - initialCamera.top) * progress;
        const aspect = window.innerWidth / window.innerHeight;
        this.camera.top = newTop;
        this.camera.bottom = -newTop;
        this.camera.left = -newTop * aspect;
        this.camera.right = newTop * aspect;
        this.camera.updateProjectionMatrix();
    }

    updateFallingBlocks() {
        const newFallingBlocks = [];
        for (const block of this.fallingBlocks) {
            if (this.handleBlockPhysics(block)) {
                newFallingBlocks.push(block);
            }
        }
        this.fallingBlocks = newFallingBlocks;
    }
    
    // Checks if the block is still relevant (i.e., hasn't fallen too far or shattered)
    handleBlockPhysics(block) {
        // Blocks that are already scored are handled in handleScore cleanup timeout
        if (block.isScored) return true; 

        block.mesh.position.copy(block.body.position);
        block.mesh.quaternion.copy(block.body.quaternion);

        // Particle logic (shattering fragments)
        if (block.life !== undefined) {
            block.life--;
            if (block.life <= 0 || block.mesh.position.y < -30) {
                removeObject(this.scene, this.world, block);
                return false;
            }
            return true;
        }

        // Off-screen cleanup (for blocks that missed the platform and sensor)
        if (block.mesh.position.y < -30) {
            removeObject(this.scene, this.world, block);
            return false;
        }

        // Stuck logic (Overhangs/Dropped blocks stuck on static obstacles)
        const timeSinceSpawn = Date.now() - block.spawnTime;
        const isSettled = block.body.sleepState === CANNON.Body.SLEEPING;
        
        if (timeSinceSpawn > 1000 && isSettled) {
            // Check if it's settled near the platform level (Y > -2, above the sensor depth)
            if (block.mesh.position.y > -2) {
                // If it settled but didn't score (i.e., landed on a static obstacle/platform part)
                return !this.handleObstacleLanding(block.body); // If handled (converted/shattered), return false
            } else if (block.mesh.position.y < -2 && !block.isScored) {
                 // It settled far below without scoring (missed sensor or sensor failure) -> clean up
                 removeObject(this.scene, this.world, block);
                 return false;
            }
        }

        return true;
    }
}