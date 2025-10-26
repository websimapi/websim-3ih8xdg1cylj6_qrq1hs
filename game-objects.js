import * as THREE from 'three';
import * as CANNON from 'cannon-es';

export const BLOCK_HEIGHT = 0.25;
export const ORIGINAL_BLOCK_SIZE = 1;
export const PLATFORM_SIZE = 4; // Size of the visible platform
export const HOLE_SIZE = 1.1; // Size of the scoring target hole (smaller than ORIGINAL_BLOCK_SIZE for challenge)

export function removeObject(scene, world, obj) {
    if (obj.mesh) {
        scene.remove(obj.mesh);
        obj.mesh.geometry.dispose();
        if (obj.mesh.material.dispose) {
             obj.mesh.material.dispose();
        } else if (Array.isArray(obj.mesh.material)) {
            obj.mesh.material.forEach(m => m.dispose());
        }
    }
    if (obj.body) world.removeBody(obj.body);
}


export function createPlatformWithHole(scene, world, defaultMaterial) {
    const platformBlocks = [];
    const height = BLOCK_HEIGHT;
    const y = -height / 2 - 0.5; // Lower the base slightly

    // Define segments around the HOLE_SIZE centered at (0, 0)
    const halfHole = HOLE_SIZE / 2;
    const outerSize = PLATFORM_SIZE;
    const halfOuter = outerSize / 2;

    const segments = [
        // Top segment
        { w: outerSize, d: halfOuter - halfHole, x: 0, z: halfOuter - (halfOuter - halfHole) / 2 },
        // Bottom segment
        { w: outerSize, d: halfOuter - halfHole, x: 0, z: -halfOuter + (halfOuter - halfHole) / 2 },
        // Left segment (fills the remaining gap)
        { w: halfOuter - halfHole, d: HOLE_SIZE, x: -halfOuter + (halfOuter - halfHole) / 2, z: 0 },
        // Right segment
        { w: halfOuter - halfHole, d: HOLE_SIZE, x: halfOuter - (halfOuter - halfHole) / 2, z: 0 },
    ];

    segments.forEach(({ w, d, x, z }, index) => {
        const geometry = new THREE.BoxGeometry(w, height, d);
        const material = new THREE.MeshLambertMaterial({ color: 0x888888 }); // Grey platform
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.set(x, y, z);
        scene.add(mesh);

        const shape = new CANNON.Box(new CANNON.Vec3(w / 2, height / 2, d / 2));
        const body = new CANNON.Body({ 
            mass: 0, 
            shape, 
            position: new CANNON.Vec3(x, y, z), 
            material: defaultMaterial,
            collisionFilterGroup: 2, // Static obstacles group
            collisionFilterMask: 1 // Collides with dynamic blocks (Group 1)
        });
        world.addBody(body);
        platformBlocks.push({ mesh, body, width: w, depth: d, type: 'obstacle' });
    });
    
    // Create scoring sensor area (invisible CANNON body)
    const sensorShape = new CANNON.Box(new CANNON.Vec3(HOLE_SIZE / 2, 5, HOLE_SIZE / 2)); // Tall sensor
    const sensorBody = new CANNON.Body({
        mass: 0,
        isTrigger: true, 
        shape: sensorShape,
        position: new CANNON.Vec3(0, y - 5, 0), // Position far below the platform
        collisionFilterGroup: 4, // Score sensor group
        collisionFilterMask: 1, // Only interacts with dynamic blocks (Group 1)
    });
    world.addBody(sensorBody);

    return { platforms: platformBlocks, scoreSensor: sensorBody };
}


export function createBlock({ x, z, width, depth, type, stack, isGoldenMode, initialY = undefined }) {
    const isBase = type === 'base';
    const height = BLOCK_HEIGHT;
    // Blocks spawn high up to fall down
    const SPAWN_Y = 1.0;
    const y = initialY !== undefined ? initialY : (type === 'active' ? SPAWN_Y : 0);

    const geometry = new THREE.BoxGeometry(width, height, depth);
    
    let color;
    if (isGoldenMode) {
        color = new THREE.Color(0xFFD700);
    } else {
        // Use random color or stack index for progression aesthetic
        color = new THREE.Color(`hsl(${stack.length * 8}, 70%, 50%)`);
    }
    const material = new THREE.MeshLambertMaterial({ color });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    
    let body = null;
    if (type === 'dropped' || type === 'active_falling' || type === 'overhang') {
        const shape = new CANNON.Box(new CANNON.Vec3(width / 2, BLOCK_HEIGHT / 2, depth / 2));
        body = new CANNON.Body({ 
            mass: 1, 
            shape, 
            position: new CANNON.Vec3(x, y, z),
            collisionFilterGroup: 1, // Dynamic body group
            collisionFilterMask: 1 | 2 | 4 // Collides with Dynamic, Static, Sensor
        });
    } else if (type === 'obstacle') {
        const shape = new CANNON.Box(new CANNON.Vec3(width / 2, BLOCK_HEIGHT / 2, depth / 2));
        body = new CANNON.Body({ 
            mass: 0, 
            shape, 
            position: new CANNON.Vec3(x, y, z),
            collisionFilterGroup: 2, // Static obstacles group
            collisionFilterMask: 1 // Collides with dynamic blocks (Group 1)
        });
    } else if (type === 'active') {
        // Active blocks don't get a body initially
    }
    
    // Attach original color for potential shattering effects
    mesh.userData.originalColor = color.clone();

    return { mesh, body, width, depth };
}

export function resizeBlock(block, newWidth, newDepth, world, defaultMaterial) {
    block.width = Math.min(newWidth, ORIGINAL_BLOCK_SIZE * 2);
    block.depth = Math.min(newDepth, ORIGINAL_BLOCK_SIZE * 2);

    // No need for physical mesh/body resizing since we are only updating 
    // the reference size for the next block to slice against.
}

export function createOverhang({
    scene, world, activeBlock,
    newX, newZ, newWidth, newDepth,
    overlap, overhangSide, defaultMaterial
}) {
    const direction = activeBlock.userData.direction;
    const overhangWidth = direction === 'x' ? Math.abs(newWidth - overlap) : newWidth;
    const overhangDepth = direction === 'z' ? Math.abs(newDepth - overlap) : newDepth;

    if (overhangWidth < 0.01 || overhangDepth < 0.01) {
        return null;
    }

    const y = activeBlock.position.y;
    const overhangX = direction === 'x' ? newX + (overlap / 2 * overhangSide) + (overhangWidth / 2 * overhangSide) : newX;
    const overhangZ = direction === 'z' ? newZ + (overlap / 2 * overhangSide) + (overhangDepth / 2 * overhangSide) : newZ;

    const geometry = new THREE.BoxGeometry(overhangWidth, BLOCK_HEIGHT, overhangDepth);
    const material = activeBlock.material.clone();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(overhangX, y, overhangZ);
    scene.add(mesh);

    const shape = new CANNON.Box(new CANNON.Vec3(overhangWidth / 2, BLOCK_HEIGHT / 2, overhangDepth / 2));
    const body = new CANNON.Body({
        mass: 1,
        shape,
        position: new CANNON.Vec3(overhangX, y, overhangZ),
        linearDamping: 0.1,
        angularDamping: 0.2,
        material: defaultMaterial,
        collisionFilterGroup: 1, // Dynamic
        collisionFilterMask: 1 | 2 | 4 // Collides with Dynamic, Static, Sensor
    });

    const speed = activeBlock.userData.speed;
    if (direction === 'x') {
        body.velocity.set(speed * 40 * overhangSide, -1, 0);
    } else {
        body.velocity.set(0, -1, speed * 40 * overhangSide);
    }
    world.addBody(body);

    return {
        mesh,
        body,
        spawnTime: Date.now(),
        stuckCounter: 0,
        originalColor: material.color.clone(),
        type: 'overhang'
    };
}

export function shatterBlock(overhang, scene, world) {
    const particleCount = 20;
    const particles = [];
    const color = overhang.originalColor || overhang.mesh.material.color;

    for (let i = 0; i < particleCount; i++) {
        const size = Math.random() * 0.08 + 0.04;
        const geometry = new THREE.BoxGeometry(size, size, size);
        const material = new THREE.MeshLambertMaterial({ color });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.copy(overhang.mesh.position);
        scene.add(mesh);

        const shape = new CANNON.Box(new CANNON.Vec3(size / 2, size / 2, size / 2));
        const body = new CANNON.Body({
            mass: 0.1,
            shape,
            position: new CANNON.Vec3().copy(overhang.mesh.position),
            linearDamping: 0.3,
            angularDamping: 0.3,
            collisionFilterGroup: 2,
            collisionFilterMask: 0
        });

        const angle = Math.random() * Math.PI * 2;
        const speed = Math.random() * 3 + 2;
        body.velocity.set(
            Math.cos(angle) * speed,
            Math.random() * 2 + 1,
            Math.sin(angle) * speed
        );

        world.addBody(body);
        particles.push({ mesh, body, life: 120 });
    }
    return particles;
}