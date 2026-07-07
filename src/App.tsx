import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Canvas, useThree, useFrame } from '@react-three/fiber';
import { motion } from 'motion/react';
import { Sky, PointerLockControls, Stars, PerspectiveCamera, Environment, Billboard, Html } from '@react-three/drei';
import { Physics, useSphere, useBox, usePlane } from '@react-three/cannon';
import * as THREE from 'three';

// --- Constants ---
const MOVEMENT_SPEED = 10;
const JUMP_FORCE = 6;
const BULLET_SPEED = 40;
const BOT_SHOOT_INTERVAL = 2000;
const MAX_BOTS_PER_TEAM = 5;
const BULLET_LIFETIME = 2500;
const MAX_PARTICLES = 15;
const MAX_EXPLOSIONS = 5;
const MAX_SMOKE_CLOUDS = 10;

// Shared geometries and materials for performance optimization
const explosionSphereGeo = new THREE.SphereGeometry(1, 4, 4);
const explosionCoreMat = new THREE.MeshBasicMaterial({ color: "#fbbf24", transparent: true, opacity: 0.4, depthWrite: false });
const explosionParticleMat = new THREE.MeshBasicMaterial({ color: "#4b5563", transparent: true, opacity: 0.2, depthWrite: false });
const smokePlaneGeo = new THREE.PlaneGeometry(1, 1);
const smokeMat = new THREE.MeshBasicMaterial({ color: "#374151", transparent: true, opacity: 0.1, depthWrite: false });

// Sound Manager
const sounds = {
  shoot: 'https://assets.mixkit.co/active_storage/sfx/1696/1696-preview.mp3', // More realistic mechanical gunshot
  explosion: 'https://assets.mixkit.co/active_storage/sfx/1703/1703-preview.mp3', // Heavy explosion
  reload: 'https://assets.mixkit.co/active_storage/sfx/1701/1701-preview.mp3', // Gun cocking
  tank: 'https://assets.mixkit.co/active_storage/sfx/2704/2704-preview.mp3', // Heavy engine rumble
  victory: 'https://assets.mixkit.co/active_storage/sfx/1435/1435-preview.mp3', // Cheering
  hit: 'https://assets.mixkit.co/active_storage/sfx/2591/2591-preview.mp3', // Impact
  beep: 'https://assets.mixkit.co/active_storage/sfx/600/600-preview.mp3',
  crash: 'https://assets.mixkit.co/active_storage/sfx/1685/1685-preview.mp3', // Heavy metal crash
  ambient: 'https://assets.mixkit.co/active_storage/sfx/1697/1697-preview.mp3', // Distant battlefield ambience
};

const audioInstances: Record<string, HTMLAudioElement> = {};
let audioEnabledGlobal = false;
const activeSounds = new Map<string, number>();
const MAX_CONCURRENT_SOUNDS = 3; // Per sound type to prevent "nhão"

const playSynthesizedSound = (type: string) => {
  // Only use as a very quiet fallback to avoid "rè" (distortion)
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    
    const now = ctx.currentTime;
    if (type === 'shoot') {
      // Use noise for a mechanical "crack" instead of a sine sweep (which sounds like a laser)
      const bufferSize = ctx.sampleRate * 0.05;
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
      
      const noise = ctx.createBufferSource();
      noise.buffer = buffer;
      
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(800, now);
      
      noise.connect(filter);
      filter.connect(gain);
      
      gain.gain.setValueAtTime(0.01, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      
      noise.start(now);
      noise.stop(now + 0.05);
    } else if (type === 'explosion') {
      osc.type = 'triangle'; // Smoother than sawtooth
      osc.frequency.setValueAtTime(40, now);
      osc.frequency.exponentialRampToValueAtTime(0.01, now + 0.5);
      gain.gain.setValueAtTime(0.03, now); // Quieter
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
      osc.start(now);
      osc.stop(now + 0.5);
    }
  } catch (e) {}
};

const playSound = (name: keyof typeof sounds, volumeMultiplier = 1) => {
  if (!audioEnabledGlobal) return;
  
  // Allow specific sound types
  const allowedSounds = ['shoot', 'explosion', 'hit', 'crash', 'victory', 'beep', 'reload'];
  if (!allowedSounds.includes(name)) return;
  
  // Rate limiting to prevent "ồn" and "nhão"
  const count = activeSounds.get(name) || 0;
  if (count >= MAX_CONCURRENT_SOUNDS && (name === 'shoot' || name === 'hit')) return;
  
  activeSounds.set(name, count + 1);

  if (name === 'shoot' || name === 'explosion' || name === 'crash') {
    playSynthesizedSound(name === 'crash' ? 'explosion' : name);
  }

  try {
    const sound = audioInstances[name];
    if (!sound) return;
    
    // Lowered base volumes significantly to prevent clipping (rè)
    const baseVolume = name === 'crash' ? 0.5 : 0.2;
    const finalVolume = baseVolume * volumeMultiplier;

    if (['shoot', 'explosion', 'crash', 'victory', 'beep', 'reload'].includes(name)) {
      const clone = sound.cloneNode() as HTMLAudioElement;
      clone.volume = Math.min(0.8, finalVolume); // Lower cap
      clone.onended = () => activeSounds.set(name, (activeSounds.get(name) || 1) - 1);
      clone.play().catch(() => activeSounds.set(name, (activeSounds.get(name) || 1) - 1));
    }
  } catch (e) {
    console.error("Audio error:", e);
  }
};

const playSpatialSound = (name: keyof typeof sounds, sourcePos: [number, number, number], playerPos: [number, number, number], maxDist = 50) => {
  const dist = Math.sqrt(
    Math.pow(sourcePos[0] - playerPos[0], 2) +
    Math.pow(sourcePos[1] - playerPos[1], 2) +
    Math.pow(sourcePos[2] - playerPos[2], 2)
  );
  
  if (dist > maxDist) return;
  
  const volumeMultiplier = Math.max(0, 1 - dist / maxDist);
  playSound(name, volumeMultiplier);
};

let nextId = 1000;
const getUniqueId = () => nextId++;

type Team = 'RED' | 'BLUE';

interface Entity {
  id: number;
  pos: [number, number, number];
  team: Team;
  health: number;
}

// --- Hooks ---
const useControls = () => {
  const actions = useRef({
    moveForward: false,
    moveBackward: false,
    moveLeft: false,
    moveRight: false,
    jump: false,
    shoot: false,
    aim: false,
    reload: false,
    toggleFireMode: false,
    grenade: false,
    enterTank: false,
    sprint: false,
  });

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      switch (e.code) {
        case 'KeyW':
        case 'ArrowUp': actions.current.moveForward = true; break;
        case 'KeyS':
        case 'ArrowDown': actions.current.moveBackward = true; break;
        case 'KeyA':
        case 'ArrowLeft': actions.current.moveLeft = true; break;
        case 'KeyD':
        case 'ArrowRight': actions.current.moveRight = true; break;
        case 'Space': actions.current.jump = true; break;
        case 'KeyR': actions.current.reload = true; break;
        case 'KeyG': actions.current.toggleFireMode = true; break;
        case 'KeyF': actions.current.grenade = true; break;
        case 'KeyE': actions.current.enterTank = true; break;
        case 'ShiftLeft':
        case 'ShiftRight': actions.current.sprint = true; break;
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      switch (e.code) {
        case 'KeyW':
        case 'ArrowUp': actions.current.moveForward = false; break;
        case 'KeyS':
        case 'ArrowDown': actions.current.moveBackward = false; break;
        case 'KeyA':
        case 'ArrowLeft': actions.current.moveLeft = false; break;
        case 'KeyD':
        case 'ArrowRight': actions.current.moveRight = false; break;
        case 'Space': actions.current.jump = false; break;
        case 'KeyR': actions.current.reload = false; break;
        case 'KeyG': actions.current.toggleFireMode = false; break;
        case 'KeyF': actions.current.grenade = false; break;
        case 'KeyE': actions.current.enterTank = false; break;
        case 'ShiftLeft':
        case 'ShiftRight': actions.current.sprint = false; break;
      }
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (e.button === 0) actions.current.shoot = true;
      if (e.button === 2) actions.current.aim = true;
    };
    const handleMouseUp = (e: MouseEvent) => {
      if (e.button === 0) actions.current.shoot = false;
      if (e.button === 2) actions.current.aim = false;
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('contextmenu', (e) => e.preventDefault());
    
    const handleMobileAction = (e: any) => {
      const { action, value } = e.detail;
      if (action in actions.current) {
        (actions.current as any)[action] = value;
      }
    };
    window.addEventListener('mobile-action', handleMobileAction);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('mobile-action', handleMobileAction);
    };
  }, []);

  return actions;
};

// --- Components ---

const Ground = () => {
  const [ref] = usePlane(() => ({
    rotation: [-Math.PI / 2, 0, 0],
    position: [0, 0, 0],
    name: 'concrete-ground'
  }));

  return (
    <mesh ref={ref as any}>
      <planeGeometry args={[1000, 1000]} />
      <meshBasicMaterial color="#2d5a27" />
    </mesh>
  );
};

const VisualBox = ({ position, args = [1, 1, 1], color = 'gray', rotation = [0, 0, 0] }: { position: [number, number, number], args?: [number, number, number], color?: string, rotation?: [number, number, number] }) => {
  return (
    <mesh position={position} rotation={rotation}>
      <boxGeometry args={args} />
      <meshBasicMaterial color={color} />
    </mesh>
  );
};

const Box = ({ position, args = [1, 1, 1], color = 'gray', name }: { position: [number, number, number], args?: [number, number, number], color?: string, name?: string }) => {
  const [ref] = useBox(() => ({
    type: 'Static',
    position,
    args,
    name,
  }));

  return (
    <mesh ref={ref as any}>
      <boxGeometry args={args} />
      <meshBasicMaterial color={color} />
    </mesh>
  );
};

const Tree = ({ position }: { position: [number, number, number] }) => {
  return (
    <Billboard position={position} follow={true}>
      {/* 2D Tree Trunk */}
      <mesh position={[0, 1, 0]}>
        <planeGeometry args={[0.6, 2]} />
        <meshBasicMaterial color="#2d1b0d" />
      </mesh>
      {/* 2D Tree Leaves - Simplified for performance */}
      <group position={[0, 3.5, 0]}>
        <mesh position={[0, 0, 0]}>
          <circleGeometry args={[1.5, 6]} />
          <meshBasicMaterial color="#1a3a16" />
        </mesh>
        <mesh position={[0, 1, 0.1]}>
          <circleGeometry args={[1.2, 6]} />
          <meshBasicMaterial color="#2d5a27" />
        </mesh>
        <mesh position={[0, 1.8, 0.2]}>
          <circleGeometry args={[0.8, 6]} />
          <meshBasicMaterial color="#3d7a34" />
        </mesh>
      </group>
    </Billboard>
  );
};

const Star = ({ position, size, color }: { position: [number, number, number], size: number, color: string }) => {
  const shape = useMemo(() => {
    const s = new THREE.Shape();
    const points = 5;
    const outerRadius = size;
    const innerRadius = size * 0.4;
    for (let i = 0; i < points * 2; i++) {
      const radius = i % 2 === 0 ? outerRadius : innerRadius;
      const angle = (i * Math.PI) / points + Math.PI / 2;
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius;
      if (i === 0) s.moveTo(x, y);
      else s.lineTo(x, y);
    }
    s.closePath();
    return s;
  }, [size]);

  return (
    <mesh position={position}>
      <shapeGeometry args={[shape]} />
      <meshBasicMaterial color={color} side={THREE.DoubleSide} />
    </mesh>
  );
};

const VietnamFlag = ({ type, size = [3, 1.8] }: { type: 'RVN' | 'NLF', size?: [number, number] }) => {
  const [width, height] = size;
  if (type === 'RVN') {
    return (
      <group>
        <mesh>
          <boxGeometry args={[width, height, 0.05]} />
          <meshBasicMaterial color="#ffff00" />
        </mesh>
        {/* 3 Red Stripes */}
        <mesh position={[0, height * 0.2, 0.03]}>
          <boxGeometry args={[width, height * 0.08, 0.01]} />
          <meshBasicMaterial color="#ff0000" />
        </mesh>
        <mesh position={[0, 0, 0.03]}>
          <boxGeometry args={[width, height * 0.08, 0.01]} />
          <meshBasicMaterial color="#ff0000" />
        </mesh>
        <mesh position={[0, -height * 0.2, 0.03]}>
          <boxGeometry args={[width, height * 0.08, 0.01]} />
          <meshBasicMaterial color="#ff0000" />
        </mesh>
      </group>
    );
  } else {
    // NLF Flag (Mặt trận Dân tộc Giải phóng miền Nam Việt Nam)
    return (
      <group>
        {/* Top Red */}
        <mesh position={[0, height / 4, 0]}>
          <boxGeometry args={[width, height / 2, 0.05]} />
          <meshBasicMaterial color="#da251d" />
        </mesh>
        {/* Bottom Blue */}
        <mesh position={[0, -height / 4, 0]}>
          <boxGeometry args={[width, height / 2, 0.05]} />
          <meshBasicMaterial color="#005aab" />
        </mesh>
        {/* Yellow Star */}
        <Star position={[0, 0, 0.03]} size={height * 0.35} color="#ffff00" />
      </group>
    );
  }
};

const IndependencePalace = ({ victory, gateRammed }: { victory: boolean, gateRammed: boolean }) => {
  const isLiberated = victory || gateRammed;
  return (
    <>
      {/* Main Building */}
      <Box position={[0, 5, -40]} args={[40, 10, 15]} color="#f0f0f0" name="concrete-building" />
      {/* Decorative Roof Edge */}
      <VisualBox position={[0, 10.2, -40]} args={[42, 0.5, 16]} color="#d0d0d0" />
      {/* Top Floor */}
      <VisualBox position={[0, 12, -40]} args={[20, 4, 10]} color="#e0e0e0" />
      {/* Roof Top Structure */}
      <VisualBox position={[0, 14.5, -40]} args={[8, 1, 6]} color="#ccc" />
      
      {/* Balcony Railing */}
      <Box position={[0, 10.5, -32.5]} args={[40, 1, 0.2]} color="#ccc" name="metal-railing" />
      
      {/* Columns */}
      {[...Array(12)].map((_, i) => (
        <Box key={`col-${i}`} position={[-20 + i * 3.6, 5, -32.5]} args={[0.6, 10, 0.6]} color="#ffffff" name="concrete-column" />
      ))}
      
      {/* Windows */}
      {[...Array(8)].map((_, i) => (
        <React.Fragment key={`win-${i}`}>
          <VisualBox position={[-16 + i * 4.5, 7, -32.6]} args={[2, 3, 0.1]} color="#111" />
          <VisualBox position={[-16 + i * 4.5, 3, -32.6]} args={[2, 3, 0.1]} color="#111" />
        </React.Fragment>
      ))}

      {/* Steps - Cleared in the center for the tank */}
      <VisualBox position={[-12, 0.5, -30]} args={[12, 1, 6]} color="#999" />
      <VisualBox position={[12, 0.5, -30]} args={[12, 1, 6]} color="#999" />
      <VisualBox position={[-12, 1.5, -31]} args={[12, 1, 6]} color="#888" />
      <VisualBox position={[12, 1.5, -31]} args={[12, 1, 6]} color="#888" />
      
      {/* Side Wings */}
      <VisualBox position={[-25, 4, -40]} args={[10, 8, 12]} color="#f0f0f0" />
      <VisualBox position={[25, 4, -40]} args={[10, 8, 12]} color="#f0f0f0" />

      {/* Flagpole */}
      <VisualBox position={[0, 16, -40]} args={[0.2, 4, 0.2]} color="#444" />
      
      {/* Flag */}
      <group position={[1.5, 17, -40]}>
        <VietnamFlag key={isLiberated ? 'NLF' : 'RVN'} type={isLiberated ? 'NLF' : 'RVN'} />
      </group>
    </>
  );
};

const FenceSection = ({ position, width, height, broken = false }: { position: [number, number, number], width: number, height: number, broken?: boolean }) => {
  const barSpacing = 1.0; // Increased spacing for performance
  const barCount = Math.floor(width / barSpacing);
  
  return (
    <group position={position}>
      {/* Top Rail */}
      {!broken || Math.random() > 0.3 ? (
        <VisualBox position={[0, height / 2, 0]} args={[width, 0.1, 0.1]} color="#222" />
      ) : null}
      {/* Bottom Rail */}
      {!broken || Math.random() > 0.3 ? (
        <VisualBox position={[0, -height / 2 + 0.5, 0]} args={[width, 0.1, 0.1]} color="#222" />
      ) : null}
      
      {/* Vertical Bars */}
      {[...Array(barCount)].map((_, i) => {
        const isMissing = broken && Math.random() > 0.5;
        if (isMissing) return null;
        
        const x = -width / 2 + i * barSpacing;
        const rotation = broken ? (Math.random() - 0.5) * 0.5 : 0;
        return (
          <group key={i} position={[x, 0, 0]} rotation={[0, 0, rotation]}>
            <VisualBox 
              position={[0, 0, 0]} 
              args={[0.05, height, 0.05]} 
              color="#111" 
            />
          </group>
        );
      })}
    </group>
  );
};

const GateDoor = ({ position, args, impulse }: { position: [number, number, number], args: [number, number, number], impulse?: [number, number, number] }) => {
  const [ref, api] = useBox(() => ({
    mass: 500,
    position,
    args,
    type: 'Dynamic',
    linearDamping: 0.5,
    angularDamping: 0.5,
    name: 'metal-gate-door',
  }));

  useEffect(() => {
    if (api && impulse) {
      // Apply initial impulse to make it fall forward when it spawns (rammed)
      api.applyImpulse(impulse, [0, 2, 0]);
      // Add some random rotation
      api.angularVelocity.set(
        (Math.random() - 0.5) * 5,
        (Math.random() - 0.5) * 5,
        (Math.random() - 0.5) * 5
      );
    } else if (api) {
      // Fallback impulse if none provided
      api.applyImpulse([0, 0, -2000], [0, 2, 0]);
    }
  }, [api, impulse]);

  return (
    <mesh ref={ref as any} castShadow receiveShadow name="metal-gate-door">
      <boxGeometry args={args} />
      <meshStandardMaterial color="#222" metalness={0.8} roughness={0.2} />
      {/* Add some decorative bars to the door pieces */}
      <mesh position={[0, 0, 0.11]}>
        <boxGeometry args={[args[0] * 0.8, 0.1, 0.05]} />
        <meshStandardMaterial color="#444" />
      </mesh>
      <mesh position={[0, 0, -0.11]}>
        <boxGeometry args={[args[0] * 0.8, 0.1, 0.05]} />
        <meshStandardMaterial color="#444" />
      </mesh>
    </mesh>
  );
};

const SoldierHanging = ({ position }: { position: [number, number, number] }) => {
  const ref = useRef<THREE.Group>(null);
  useFrame((state) => {
    if (!ref.current) return;
    const t = state.clock.elapsedTime;
    // Desperate swinging and kicking
    ref.current.rotation.z = Math.sin(t * 4 + position[0]) * 0.3;
    ref.current.rotation.x = Math.cos(t * 3 + position[2]) * 0.2;
    
    // Kicking legs
    const leftLeg = ref.current.children[3];
    const rightLeg = ref.current.children[4];
    if (leftLeg) leftLeg.rotation.x = Math.sin(t * 10) * 0.5;
    if (rightLeg) rightLeg.rotation.x = Math.cos(t * 10) * 0.5;
  });

  return (
    <group ref={ref} position={position}>
      {/* Body */}
      <VisualBox position={[0, -0.6, 0]} args={[0.4, 1.2, 0.4]} color="#d4af37" /> {/* Yellow uniform */}
      {/* Head */}
      <VisualBox position={[0, 0, 0]} args={[0.5, 0.5, 0.5]} color="#f5d5b0" />
      {/* Arms reaching up - desperate grip */}
      <VisualBox position={[-0.2, 0.3, 0]} args={[0.15, 0.8, 0.15]} color="#d4af37" rotation={[0, 0, 0.3]} />
      <VisualBox position={[0.2, 0.3, 0]} args={[0.15, 0.8, 0.15]} color="#d4af37" rotation={[0, 0, -0.3]} />
      {/* Legs dangling/kicking */}
      <VisualBox position={[-0.1, -1.5, 0]} args={[0.15, 0.8, 0.15]} color="#d4af37" />
      <VisualBox position={[0.1, -1.5, 0]} args={[0.15, 0.8, 0.15]} color="#d4af37" />
    </group>
  );
};

const HelicopterEscape = ({ active }: { active: boolean }) => {
  const group = useRef<THREE.Group>(null);
  const mainRotorRef = useRef<THREE.Group>(null);
  const tailRotorRef = useRef<THREE.Group>(null);
  const startTime = useRef<number | null>(null);
  
  useFrame((state) => {
    if (!active || !group.current) {
      startTime.current = null;
      return;
    }
    if (startTime.current === null) startTime.current = state.clock.elapsedTime;
    
    const elapsed = state.clock.elapsedTime - startTime.current;
    const t = state.clock.elapsedTime;
    
    // Helicopter flying away sequence
    // Start from roof of palace (0, 15, -40 world Z)
    // Since this is inside Gate (at -15 Z), relative Z is -25
    const progress = Math.min(1, elapsed / 25); // Even slower escape for better visibility
    
    const x = Math.sin(t * 0.3) * 20 * progress;
    // Stay lower for longer so the camera can see it
    const y = 18 + Math.pow(progress, 2) * 80; 
    const z = -25 - progress * 350;
    
    group.current.position.set(x, y, z);
    group.current.rotation.z = Math.sin(t * 2) * 0.15;
    group.current.rotation.x = -0.2; // Lean forward
    group.current.rotation.y = Math.sin(t * 0.5) * 0.3;
    
    // Rotate main rotor
    if (mainRotorRef.current) mainRotorRef.current.rotation.y = t * 60;
    
    // Rotate tail rotor
    if (tailRotorRef.current) tailRotorRef.current.rotation.x = t * 60;
  });

  if (!active) return null;

  return (
    <group ref={group} scale={1.5}>
      {/* Helicopter Body - UH-1 Huey style */}
      <VisualBox position={[0, 0, 0]} args={[3.2, 2.6, 7.5]} color="#3a4118" /> {/* Darker Olive */}
      {/* Cockpit */}
      <mesh position={[0, 0.2, 2.8]}>
        <boxGeometry args={[3, 2, 2.5]} />
        <meshBasicMaterial color="#111" opacity={0.9} transparent />
      </mesh>
      {/* Tail Boom */}
      <group position={[0, 0.8, -4.8]}>
        <VisualBox position={[0, 0, 0]} args={[0.7, 0.7, 5.5]} color="#3a4118" />
        {/* Tail Fin */}
        <VisualBox position={[0, 1, -2.5]} args={[0.1, 2, 1.2]} color="#3a4118" />
        {/* Tail Rotor */}
        <group position={[0.5, 1, -2.5]} ref={tailRotorRef}>
          <VisualBox position={[0, 0, 0]} args={[0.1, 3, 0.2]} color="#000" />
        </group>
      </group>
      {/* Main Rotor Hub */}
      <group position={[0, 1.6, 0]} ref={mainRotorRef}>
        <VisualBox position={[0, 0, 0]} args={[18, 0.1, 1.2]} color="#000" />
        <VisualBox position={[0, 0, 0]} args={[1.2, 0.1, 18]} color="#000" />
      </group>
      
      {/* Skids */}
      <VisualBox position={[-1.6, -1.6, 0]} args={[0.3, 0.3, 8.5]} color="#222" />
      <VisualBox position={[1.6, -1.6, 0]} args={[0.3, 0.3, 8.5]} color="#222" />
      <VisualBox position={[-1.6, -1, 1.5]} args={[0.15, 1.2, 0.15]} color="#222" />
      <VisualBox position={[-1.6, -1, -1.5]} args={[0.15, 1.2, 0.15]} color="#222" />
      <VisualBox position={[1.6, -1, 1.5]} args={[0.15, 1.2, 0.15]} color="#222" />
      <VisualBox position={[1.6, -1, -1.5]} args={[0.15, 1.2, 0.15]} color="#222" />

      {/* Fleeing soldiers clinging to skids - "đu càng" */}
      <SoldierHanging position={[-1.6, -1.6, 2]} />
      <SoldierHanging position={[-1.6, -1.6, 0]} />
      <SoldierHanging position={[-1.6, -1.6, -2]} />
      <SoldierHanging position={[1.6, -1.6, 2.5]} />
      <SoldierHanging position={[1.6, -1.6, 0.5]} />
      <SoldierHanging position={[1.6, -1.6, -1.5]} />
      <SoldierHanging position={[0, -1.6, 4]} /> {/* One really desperate one at the front skid crossbar */}
      
    </group>
  );
};

const Gate = ({ rammed, victory, isCutsceneActive }: { rammed: boolean, victory: boolean, isCutsceneActive: boolean }) => {
  return (
    <>
      {/* Main Pillars */}
      <Box position={[-6.5, 3, -15]} args={[1.5, 6, 1.5]} color="#333" name="gate" />
      <Box position={[6.5, 3, -15]} args={[1.5, 6, 1.5]} color="#333" name="gate" />
      {/* Top Arch */}
      <Box position={[0, 6.5, -15]} args={[15, 1.5, 1.5]} color="#333" name="gate" />
      
      {/* Fence Left */}
      <FenceSection position={[-16, 2.5, -15]} width={18} height={4} broken={true} />
      {/* Fence Right */}
      <FenceSection position={[16, 2.5, -15]} width={18} height={4} broken={false} />
      
      {rammed && (
        <>
          {/* Left Door - Break into 4 pieces for more dramatic physics */}
          <GateDoor position={[-3.75, 4.5, -15.1]} args={[2.5, 3, 0.2]} impulse={[-1500, 800, -4000]} />
          <GateDoor position={[-1.25, 4.5, -15.1]} args={[2.5, 3, 0.2]} impulse={[-800, 800, -6000]} />
          <GateDoor position={[-3.75, 1.5, -15.1]} args={[2.5, 3, 0.2]} impulse={[-1500, 400, -3000]} />
          <GateDoor position={[-1.25, 1.5, -15.1]} args={[2.5, 3, 0.2]} impulse={[-800, 400, -5000]} />
          
          {/* Right Door - Break into 4 pieces */}
          <GateDoor position={[3.75, 4.5, -14.9]} args={[2.5, 3, 0.2]} impulse={[1500, 800, -4000]} />
          <GateDoor position={[1.25, 4.5, -14.9]} args={[2.5, 3, 0.2]} impulse={[800, 800, -6000]} />
          <GateDoor position={[3.75, 1.5, -14.9]} args={[2.5, 3, 0.2]} impulse={[1500, 400, -3000]} />
          <GateDoor position={[1.25, 1.5, -14.9]} args={[2.5, 3, 0.2]} impulse={[800, 400, -5000]} />
        </>
      )}
      {!rammed && (
        <>
          <group position={[0, 3, -15]}>
            <FenceSection position={[-2.5, 0, 0]} width={5} height={6} />
            <FenceSection position={[2.5, 0, 0]} width={5} height={6} />
          </group>
        </>
      )}
      
      <HelicopterEscape active={victory || isCutsceneActive} />
    </>
  );
};

const Debris = ({ position, color }: { position: [number, number, number], color: string }) => {
  const meshRef = useRef<THREE.Mesh>(null);
  const velocity = useMemo(() => new THREE.Vector3(
    (Math.random() - 0.5) * 10,
    Math.random() * 10,
    (Math.random() - 0.5) * 10
  ), []);
  const gravity = -9.81;
  const startTime = useRef(Date.now());

  useFrame((_, delta) => {
    if (!meshRef.current) return;
    const elapsed = (Date.now() - startTime.current) / 1000;
    if (elapsed > 2) return;

    velocity.y += gravity * delta;
    meshRef.current.position.x += velocity.x * delta;
    meshRef.current.position.y += velocity.y * delta;
    meshRef.current.position.z += velocity.z * delta;
    meshRef.current.rotation.x += delta * 5;
    meshRef.current.rotation.y += delta * 5;
    
    if (meshRef.current.position.y < 0) {
      meshRef.current.position.y = 0;
      velocity.set(0, 0, 0);
    }
  });

  return (
    <mesh ref={meshRef} position={new THREE.Vector3(...position)}>
      <boxGeometry args={[0.2, 0.2, 0.2]} />
      <meshBasicMaterial color={color} />
    </mesh>
  );
};

const Tank = ({ active, isControlling, isCutsceneActive, onHitGate, onUpdatePos, onShoot, team, gameStarted }: { 
  active: boolean, 
  isControlling: boolean, 
  isCutsceneActive?: boolean,
  onHitGate: () => void, 
  onUpdatePos: (p: [number, number, number]) => void,
  onShoot: (pos: THREE.Vector3, dir: THREE.Vector3, team: Team, isTankShell?: boolean) => void,
  team: Team,
  gameStarted: boolean
}) => {
  const [ref, api] = useBox(() => ({
    mass: 20000,
    position: [0, 1.5, 80],
    args: [4, 3, 8],
    type: 'Dynamic',
    linearDamping: 0.3,
    angularDamping: 0.3,
    angularFactor: [0, 1, 0], // Prevent flipping by only allowing rotation around Y axis
    name: 'tank-BLUE',
    onCollide: (e) => {
      if (e.body.name === 'gate' || e.body.name === 'gate-door') {
        onHitGate();
      }
    }
  }));

  const controls = useControls();
  const pos = useRef([0, 0, 0]);
  const velocity = useRef([0, 0, 0]);
  const rotation = useRef([0, 0, 0]);
  const turretRotation = useRef(0);
  const barrelElevation = useRef(0);
  const hitTriggered = useRef(false);
  const lastShootTime = useRef(0);
  const { camera, mouse } = useThree();
  
  useEffect(() => {
    if (isControlling && api) {
      api.wakeUp();
    }
  }, [isControlling, api]);
  
  useEffect(() => {
    if (!api?.position) return;
    return api.position.subscribe(p => {
      pos.current = p;
      onUpdatePos(p as [number, number, number]);
      if (active && p[2] <= -14 && !hitTriggered.current) {
        hitTriggered.current = true;
        onHitGate();
      }
    });
  }, [api, active, onHitGate, onUpdatePos]);

  useEffect(() => {
    if (!api?.velocity) return;
    return api.velocity.subscribe(v => velocity.current = v);
  }, [api]);

  useEffect(() => {
    if (!api?.rotation) return;
    return api.rotation.subscribe(r => rotation.current = r);
  }, [api]);

  useFrame((state) => {
    if (!active || !api || !gameStarted) return;

    const { moveForward, moveBackward, moveLeft, moveRight, shoot } = controls.current;

    if (isControlling) {
      api.wakeUp();
      let yRot = rotation.current[1];

      // Turret and Barrel rotation based on camera
      // camera.rotation.y is world yaw, yRot is tank world yaw
      let targetTurretYaw = -(camera.rotation.y - yRot);
      
      // Normalize targetTurretYaw to [-PI, PI]
      while (targetTurretYaw - turretRotation.current > Math.PI) targetTurretYaw -= Math.PI * 2;
      while (targetTurretYaw - turretRotation.current < -Math.PI) targetTurretYaw += Math.PI * 2;
      
      turretRotation.current = THREE.MathUtils.lerp(turretRotation.current, targetTurretYaw, 0.1);
      barrelElevation.current = THREE.MathUtils.lerp(barrelElevation.current, -camera.rotation.x, 0.1);

      // Tank-style controls
      const moveForwardVal = Number(moveForward) - Number(moveBackward);
      const turnVal = Number(moveLeft) - Number(moveRight);

      // Forward/Backward relative to tank orientation
      if (moveForwardVal !== 0) {
        const speed = 12000000 * moveForwardVal;
        api.applyLocalForce([0, 0, -speed], [0, 0, 0]);
      }

      // Steering
      if (turnVal !== 0) {
        api.angularVelocity.set(0, turnVal * 1.0, 0);
      } else {
        api.angularVelocity.set(0, 0, 0);
      }

      // Auto-ram logic when within 100 units of gate (gate is at -15)
      // Only apply if NOT controlling or if explicitly pressing forward to help the player
      if (!isControlling || moveForward) {
        if (pos.current[2] < 85 && pos.current[2] > -20) {
          api.applyLocalForce([0, 0, -20000000], [0, 0, 0]);
        }
      }

      // Camera follow - adjusted to look from turret perspective
      if (!isCutsceneActive) {
        const camOffset = new THREE.Vector3(0, 6, 18).applyAxisAngle(new THREE.Vector3(0, 1, 0), yRot);
        camera.position.lerp(new THREE.Vector3(pos.current[0] + camOffset.x, pos.current[1] + camOffset.y, pos.current[2] + camOffset.z), 0.1);
      }
      
      // Shooting
      if (shoot) {
        const now = state.clock.elapsedTime;
        if (now - lastShootTime.current > 1.5) { // 1.5s cooldown for tank
          // Direction includes turret rotation and barrel elevation
          const baseDir = new THREE.Vector3(0, 0, -1);
          baseDir.applyAxisAngle(new THREE.Vector3(1, 0, 0), barrelElevation.current);
          baseDir.applyAxisAngle(new THREE.Vector3(0, 1, 0), turretRotation.current);
          const dir = baseDir.applyAxisAngle(new THREE.Vector3(0, 1, 0), yRot);
          
          const spawnPos = new THREE.Vector3(pos.current[0], pos.current[1] + 2, pos.current[2]).add(dir.clone().multiplyScalar(5));
          onShoot(spawnPos, dir, team, true);
          lastShootTime.current = now;
          
          // Tank recoil
          api.applyImpulse([dir.x * -5000, 0, dir.z * -5000], [0, 0, 0]);
        }
      }
    } else {
      // Auto move towards the gate
      api.wakeUp();
      const currentZ = pos.current[2];
      const targetZ = -15; // Gate position
      
      if (currentZ > targetZ + 5) {
        // Move forward
        api.applyLocalForce([0, 0, -12000000], [0, 0, 0]);
        
        // Basic steering to stay centered
        const currentX = pos.current[0];
        if (currentX > 2) {
          api.angularVelocity.set(0, 0.4, 0);
        } else if (currentX < -2) {
          api.angularVelocity.set(0, -0.4, 0);
        } else {
          api.angularVelocity.set(0, 0, 0);
        }
      }
      
      // Auto-ram logic (within 100 units of gate)
      if (currentZ < 85 && currentZ > -20) {
        api.applyLocalForce([0, 0, -20000000], [0, 0, 0]);
      }
    }
  });

  const turretRef = useRef<THREE.Group>(null);
  const barrelRef = useRef<THREE.Group>(null);

  useFrame(() => {
    if (turretRef.current) {
      turretRef.current.rotation.y = turretRotation.current;
    }
    if (barrelRef.current) {
      barrelRef.current.rotation.x = barrelElevation.current;
    }
  });

  if (!active) return null;

  return (
    <group ref={ref as any}>
      {/* Tank Body */}
      <mesh>
        <boxGeometry args={[4.2, 1.8, 8.2]} />
        <meshBasicMaterial color="#2d5a27" />
      </mesh>
      {/* Top Deck */}
      <mesh position={[0, 1, 0]}>
        <boxGeometry args={[3.8, 0.4, 7.8]} />
        <meshBasicMaterial color="#244a20" />
      </mesh>
      {/* Left Track */}
      <mesh position={[-2.1, -0.4, 0]}>
        <boxGeometry args={[0.9, 1.4, 8.4]} />
        <meshBasicMaterial color="#1a1a1a" />
      </mesh>
      {/* Right Track */}
      <mesh position={[2.1, -0.4, 0]}>
        <boxGeometry args={[0.9, 1.4, 8.4]} />
        <meshBasicMaterial color="#1a1a1a" />
      </mesh>
      {/* Wheels */}
      {[...Array(6)].map((_, i) => (
        <React.Fragment key={i}>
          <mesh position={[-2.1, -0.8, (i - 2.5) * 1.4]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.5, 0.5, 1, 8]} />
            <meshBasicMaterial color="#111" />
          </mesh>
          <mesh position={[2.1, -0.8, (i - 2.5) * 1.4]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.5, 0.5, 1, 8]} />
            <meshBasicMaterial color="#111" />
          </mesh>
        </React.Fragment>
      ))}
      
      {/* Turret Group */}
      <group position={[0, 1.2, -0.5]} ref={turretRef}>
        <mesh>
          <cylinderGeometry args={[1.8, 2.2, 1.2, 8]} />
          <meshBasicMaterial color="#2d5a27" />
        </mesh>
        {/* Hatch */}
        <mesh position={[0.6, 0.6, 0.4]}>
          <cylinderGeometry args={[0.5, 0.5, 0.1, 8]} />
          <meshBasicMaterial color="#1a3a16" />
        </mesh>
        {/* Machine Gun */}
        <mesh position={[-0.8, 0.8, 0.2]} rotation={[0.2, 0, 0]}>
          <boxGeometry args={[0.1, 0.1, 1.5]} />
          <meshBasicMaterial color="#111" />
        </mesh>
        
        {/* Barrel Assembly */}
        <group position={[0, 0.2, -1.8]} ref={barrelRef}>
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.25, 0.35, 6, 8]} />
            <meshBasicMaterial color="#1a3a16" />
          </mesh>
          {/* Muzzle Brake */}
          <mesh position={[0, 0, -3.2]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.4, 0.4, 0.6, 8]} />
            <meshBasicMaterial color="#111" />
          </mesh>
        </group>
      </group>
      
      {/* Fuel Tanks at back */}
      <mesh position={[-1, 0.5, 4.2]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.4, 0.4, 1.5, 8]} />
        <meshBasicMaterial color="#1a3a16" />
      </mesh>
      <mesh position={[1, 0.5, 4.2]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.4, 0.4, 1.5, 8]} />
        <meshBasicMaterial color="#1a3a16" />
      </mesh>

      {/* Flag */}
      <mesh position={[1, 2.5, 1]}>
        <boxGeometry args={[0.1, 2, 0.1]} />
        <meshBasicMaterial color="#444" />
      </mesh>
      <group position={[1, 3.5, 1.6]} rotation={[0, Math.PI / 2, 0]}>
        <VietnamFlag type="NLF" size={[1.2, 0.8]} />
      </group>
    </group>
  );
};

const Bot = ({ 
  id, 
  position, 
  team, 
  onShoot, 
  bots,
  botPositions,
  playerPos,
  health,
  playerTeam,
  gameStarted
}: { 
  id: number, 
  position: [number, number, number], 
  team: Team, 
  onShoot: (pos: THREE.Vector3, dir: THREE.Vector3, team: Team) => void,
  bots: Entity[],
  botPositions: React.MutableRefObject<Record<number, [number, number, number]>>,
  playerPos: React.MutableRefObject<[number, number, number]>,
  health: number,
  playerTeam: Team,
  gameStarted: boolean
}) => {
  const [ref, api] = useBox(() => ({
    mass: 1,
    position,
    args: [1, 2, 1],
    linearDamping: 0.9,
    angularDamping: 0.9,
    name: `bot-${team}-${id}`,
  }));

  const [hitFlash, setHitFlash] = useState(false);
  const prevHealth = useRef(health);

  useEffect(() => {
    if (health < prevHealth.current) {
      setHitFlash(true);
      const timer = setTimeout(() => setHitFlash(false), 150);
      return () => clearTimeout(timer);
    }
    prevHealth.current = health;
  }, [health]);

  const lastShootTime = useRef(0);
  const currentPos = useRef<[number, number, number]>([0, 0, 0]);
  useEffect(() => {
    if (!api?.position) return;
    return api.position.subscribe(p => {
      currentPos.current = p;
      botPositions.current[id] = p;
    });
  }, [api, botPositions, id]);

  const targetRef = useRef<[number, number, number] | null>(null);
  const distRef = useRef<number>(Infinity);

  useFrame((state) => {
    if (!ref.current || !api || !gameStarted) return;
    
    // Find nearest enemy - only update every 10 frames for performance
    if (state.clock.elapsedTime * 60 % 10 < 1) {
      let nearestEnemyPos: [number, number, number] | null = null;
      let minDist = Infinity;

      // Check player
      if (team !== playerTeam) {
        const dist = new THREE.Vector3(...playerPos.current).distanceTo(new THREE.Vector3(...currentPos.current));
        if (dist < minDist) {
          minDist = dist;
          nearestEnemyPos = playerPos.current;
        }
      }

      // Check other bots
      bots.forEach(b => {
        if (b.team !== team && b.id !== id) {
          const bPos = botPositions.current[b.id] || b.pos;
          const dist = new THREE.Vector3(...bPos).distanceTo(new THREE.Vector3(...currentPos.current));
          if (dist < minDist) {
            minDist = dist;
            nearestEnemyPos = bPos;
          }
        }
      });
      
      targetRef.current = nearestEnemyPos;
      distRef.current = minDist;
    }

    const nearestEnemyPos = targetRef.current;
    const minDist = distRef.current;

    if (nearestEnemyPos) {
      const targetVec = new THREE.Vector3(...nearestEnemyPos);
      const dir = targetVec.clone().sub(new THREE.Vector3(...currentPos.current)).normalize();
      
      // Move logic
      if (minDist > 12) {
        api.velocity.set(dir.x * 3, -1, dir.z * 3);
      } else if (minDist < 6) {
        api.velocity.set(-dir.x * 2, -1, -dir.z * 2);
      } else {
        api.velocity.set(0, -1, 0);
      }

      // Rotate
      const angle = Math.atan2(dir.x, dir.z);
      api.rotation.set(0, angle, 0);

      // Shoot
      if (Date.now() - lastShootTime.current > BOT_SHOOT_INTERVAL + Math.random() * 500) {
        const shootPos = new THREE.Vector3(...currentPos.current).add(new THREE.Vector3(0, 0.5, 0));
        playSound('shoot');
        onShoot(shootPos, dir, team);
        lastShootTime.current = Date.now();
      }
    }
  });

  return (
    <group ref={ref as any} name={`bot-${team}-${id}`}>
      {/* Body Representation */}
      {team === 'BLUE' ? (
        // Quân Giải Phóng: Red on top, Blue on bottom
        <>
          <mesh position={[0, 0.5, 0]}>
            <boxGeometry args={[1, 1, 1]} />
            <meshBasicMaterial color={hitFlash ? "#ff0000" : "#da251d"} />
          </mesh>
          <mesh position={[0, -0.5, 0]}>
            <boxGeometry args={[1, 1, 1]} />
            <meshBasicMaterial color={hitFlash ? "#ff0000" : "#005aab"} />
          </mesh>
          {/* Star */}
          <mesh position={[0, 0, 0.51]}>
            <circleGeometry args={[0.2, 5]} />
            <meshBasicMaterial color="#ffff00" />
          </mesh>
          {/* Helmet */}
          <mesh position={[0, 1.1, 0]}>
            <sphereGeometry args={[0.55, 8, 8, 0, Math.PI * 2, 0, Math.PI / 2]} />
            <meshBasicMaterial color="#1a3a16" />
          </mesh>
          {/* Backpack */}
          <mesh position={[0, 0.2, -0.6]}>
            <boxGeometry args={[0.7, 1, 0.3]} />
            <meshBasicMaterial color="#3d2b1f" />
          </mesh>
        </>
      ) : (
        // Quân Cộng Hòa: Yellow with 3 red stripes
        <>
          <mesh>
            <boxGeometry args={[1, 2, 1]} />
            <meshBasicMaterial color={hitFlash ? "#ff0000" : "#ffff00"} />
          </mesh>
          {/* 3 Red Stripes */}
          <mesh position={[0, 0.2, 0.51]}>
            <boxGeometry args={[0.8, 0.05, 0.01]} />
            <meshBasicMaterial color="#ff0000" />
          </mesh>
          <mesh position={[0, 0, 0.51]}>
            <boxGeometry args={[0.8, 0.05, 0.01]} />
            <meshBasicMaterial color="#ff0000" />
          </mesh>
          <mesh position={[0, -0.2, 0.51]}>
            <boxGeometry args={[0.8, 0.05, 0.01]} />
            <meshBasicMaterial color="#ff0000" />
          </mesh>
          {/* Helmet */}
          <mesh position={[0, 1.1, 0]}>
            <sphereGeometry args={[0.55, 8, 8, 0, Math.PI * 2, 0, Math.PI / 2]} />
            <meshBasicMaterial color="#2d5a27" />
          </mesh>
          {/* Backpack */}
          <mesh position={[0, 0.2, -0.6]}>
            <boxGeometry args={[0.7, 1, 0.3]} />
            <meshBasicMaterial color="#222" />
          </mesh>
        </>
      )}

      {/* Visor */}
      <mesh position={[0, 0.7, 0.52]}>
        <boxGeometry args={[0.8, 0.2, 0.05]} />
        <meshBasicMaterial color="black" />
      </mesh>

      {/* Gun */}
      <Gun 
        type={team === 'BLUE' ? 'AK47' : 'M16'} 
        position={[0.6, 0, 0.4]} 
        rotation={[0, 0, 0]} 
        scale={0.5} 
      />

      {/* Health Bar for enemies */}
      {team !== playerTeam && (
        <Billboard position={[0, 1.5, 0]}>
          <mesh position={[0, 0, 0]}>
            <planeGeometry args={[1.2, 0.15]} />
            <meshBasicMaterial color="black" transparent opacity={0.5} />
          </mesh>
          <mesh position={[-(1.2 * (1 - health / 100)) / 2, 0, 0.01]}>
            <planeGeometry args={[1.2 * (health / 100), 0.1]} />
            <meshBasicMaterial color={health > 50 ? "#00ff00" : health > 25 ? "#ffff00" : "#ff0000"} />
          </mesh>
        </Billboard>
      )}
    </group>
  );
};

const Gun = ({ type, position, rotation, scale = 1 }: { type: 'AK47' | 'M16', position: [number, number, number], rotation: [number, number, number], scale?: number }) => {
  return (
    <group position={position} rotation={rotation} scale={scale}>
      {type === 'AK47' ? (
        <group>
          {/* Receiver */}
          <mesh>
            <boxGeometry args={[0.1, 0.15, 0.5]} />
            <meshBasicMaterial color="#222" />
          </mesh>
          {/* Barrel */}
          <mesh position={[0, 0.04, -0.5]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.02, 0.02, 0.6, 6]} />
            <meshBasicMaterial color="#111" />
          </mesh>
          {/* Wood Stock */}
          <mesh position={[0, -0.02, 0.45]} rotation={[0.1, 0, 0]}>
            <boxGeometry args={[0.09, 0.18, 0.5]} />
            <meshBasicMaterial color="#5d3a1a" />
          </mesh>
          {/* Wood Handguard */}
          <mesh position={[0, 0.02, -0.3]}>
            <boxGeometry args={[0.11, 0.12, 0.3]} />
            <meshBasicMaterial color="#5d3a1a" />
          </mesh>
          {/* Curved Magazine */}
          <mesh position={[0, -0.2, -0.1]} rotation={[0.4, 0, 0]}>
            <boxGeometry args={[0.06, 0.3, 0.15]} />
            <meshBasicMaterial color="#111" />
          </mesh>
        </group>
      ) : (
        <group>
          {/* Receiver */}
          <mesh>
            <boxGeometry args={[0.1, 0.18, 0.6]} />
            <meshBasicMaterial color="#333" />
          </mesh>
          {/* Barrel */}
          <mesh position={[0, 0.04, -0.6]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.02, 0.02, 0.7, 6]} />
            <meshBasicMaterial color="#222" />
          </mesh>
          {/* Stock */}
          <mesh position={[0, 0, 0.5]}>
            <boxGeometry args={[0.09, 0.18, 0.4]} />
            <meshBasicMaterial color="#111" />
          </mesh>
          {/* Handguard */}
          <mesh position={[0, 0.04, -0.35]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.06, 0.06, 0.4, 6]} />
            <meshBasicMaterial color="#111" />
          </mesh>
          {/* Straight Magazine */}
          <mesh position={[0, -0.2, -0.1]}>
            <boxGeometry args={[0.06, 0.25, 0.1]} />
            <meshBasicMaterial color="#222" />
          </mesh>
          {/* Carry Handle */}
          <mesh position={[0, 0.12, 0]}>
            <boxGeometry args={[0.04, 0.05, 0.3]} />
            <meshBasicMaterial color="#222" />
          </mesh>
        </group>
      )}
    </group>
  );
};

const Weapon = ({ weaponRef }: { weaponRef: React.RefObject<THREE.Group | null> }) => {
  return (
    <group ref={weaponRef as any}>
      <Gun type="AK47" position={[0.3, -0.4, -0.6]} rotation={[0, 0, 0]} scale={0.8} />
    </group>
  );
};

const Player = ({ onShoot, onThrowGrenade, playerPosRef, team, onWeaponUpdate, initialPosition = [0, 2, 10], isCutsceneActive, gameStarted }: { 
  onShoot: (pos: THREE.Vector3, dir: THREE.Vector3, team: Team, isTankShell?: boolean) => void, 
  onThrowGrenade: (pos: THREE.Vector3, dir: THREE.Vector3, team: Team) => void,
  playerPosRef: React.MutableRefObject<[number, number, number]>, 
  team: Team,
  onWeaponUpdate: (state: { ammo: number, fireMode: 'AUTO' | 'SINGLE', isReloading: boolean, grenades: number }) => void,
  initialPosition?: [number, number, number],
  isCutsceneActive?: boolean,
  gameStarted: boolean
}) => {
  const { camera, scene } = useThree();
  const weaponRef = useRef<THREE.Group>(null);
  const [ref, api] = useSphere(() => ({
    mass: 1,
    type: 'Dynamic',
    position: initialPosition,
    args: [0.6],
    fixedRotation: true,
    name: 'player',
    linearDamping: 0.9,
    angularDamping: 0.9,
  }));

  const velocity = useRef([0, 0, 0]);
  useEffect(() => {
    if (!api?.velocity) return;
    return api.velocity.subscribe((v) => (velocity.current = v));
  }, [api]);

  const pos = useRef([0, 0, 0]);
  useEffect(() => {
    if (!api?.position) return;
    return api.position.subscribe((p) => {
      pos.current = p;
      playerPosRef.current = p;
    });
  }, [api, playerPosRef]);

  const controls = useControls();
  const lastShootTime = useRef(0);
  const lastGrenadeTime = useRef(0);
  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  const recoilRef = useRef(new THREE.Vector3(0, 0, 0));
  const recoilVelocity = useRef(new THREE.Vector3(0, 0, 0));
  const recoilOffset = useRef(0);
  const shakeRef = useRef(0);

  // Weapon State
  const [ammo, setAmmo] = useState(30);
  const [grenadeCount, setGrenadeCount] = useState(3);
  const [isReloading, setIsReloading] = useState(false);
  const [fireMode, setFireMode] = useState<'AUTO' | 'SINGLE'>('AUTO');
  const [isAiming, setIsAiming] = useState(false);
  const canShoot = useRef(true);
  const canThrow = useRef(true);

  // Update Parent HUD
  useEffect(() => {
    onWeaponUpdate({ ammo, fireMode, isReloading, grenades: grenadeCount });
  }, [ammo, fireMode, isReloading, grenadeCount, onWeaponUpdate]);

  useEffect(() => {
    const handleImpact = (e: any) => {
      const { pos: impactPos } = e.detail;
      const dist = new THREE.Vector3(...pos.current).distanceTo(impactPos);
      if (dist < 15) {
        shakeRef.current = Math.max(shakeRef.current, (1 - dist / 15) * 0.5);
      }
    };
    const handleGateRammed = () => {
      shakeRef.current = 1.5; // Massive shake
    };
    window.addEventListener('bullet-impact', handleImpact);
    window.addEventListener('gate-rammed', handleGateRammed);
    return () => {
      window.removeEventListener('bullet-impact', handleImpact);
      window.removeEventListener('gate-rammed', handleGateRammed);
    };
  }, []);

  const direction = useMemo(() => new THREE.Vector3(), []);
  const frontVector = useMemo(() => new THREE.Vector3(), []);
  const sideVector = useMemo(() => new THREE.Vector3(), []);

  const prevControls = useRef(controls.current);

  useFrame((state) => {
    if (!gameStarted) return;
    const { moveForward, moveBackward, moveLeft, moveRight, jump, shoot, aim, reload, toggleFireMode, grenade, enterTank, sprint } = controls.current;
    
    // Handle one-shot actions
    if (toggleFireMode && !prevControls.current.toggleFireMode) {
      setFireMode(prev => prev === 'AUTO' ? 'SINGLE' : 'AUTO');
    }
    if (reload && !prevControls.current.reload && ammo < 30 && !isReloading) {
      playSound('reload');
      setIsReloading(true);
      setTimeout(() => {
        setAmmo(30);
        setIsReloading(false);
      }, 2000);
    }
    
    prevControls.current = { ...controls.current };

    const shake = shakeRef.current;
    const shakeOffset = new THREE.Vector3(
      (Math.random() - 0.5) * shake,
      (Math.random() - 0.5) * shake,
      (Math.random() - 0.5) * shake
    );
    
    const targetCamPos = new THREE.Vector3(pos.current[0], pos.current[1] + 0.75, pos.current[2]).add(shakeOffset);
    if (!isCutsceneActive) {
      camera.position.lerp(targetCamPos, 0.5);
    }
    shakeRef.current *= 0.9; // Decay shake
    
    // ADS Logic
    setIsAiming(aim);
    const perspectiveCamera = camera as THREE.PerspectiveCamera;
    if (perspectiveCamera.isPerspectiveCamera) {
      const targetFOV = aim ? 45 : 75;
      perspectiveCamera.fov = THREE.MathUtils.lerp(perspectiveCamera.fov, targetFOV, 0.1);
      perspectiveCamera.updateProjectionMatrix();
    }

    // Weapon follow camera with bobbing and sway
    if (weaponRef.current) {
      const targetWeaponPos = aim 
        ? new THREE.Vector3(0, -0.15, -0.3) // ADS Position
        : new THREE.Vector3(0.3, -0.4, -0.6); // Hipfire Position
      
      // Sophisticated Recoil System
      // Apply spring-like physics to recoil
      const springK = 0.4; // Spring stiffness
      const damping = 0.2; // Damping
      
      const force = recoilRef.current.clone().multiplyScalar(-springK);
      recoilVelocity.current.add(force);
      recoilVelocity.current.multiplyScalar(1 - damping);
      recoilRef.current.add(recoilVelocity.current);

      // Visual kickback (positional)
      // x: horizontal kick, y: vertical kick, z: backward kick
      const kickback = new THREE.Vector3(
        recoilRef.current.y * 0.1, // Horizontal
        recoilRef.current.x * 0.2, // Vertical
        recoilRef.current.x * 0.5  // Backward
      );
      
      const finalWeaponPos = targetWeaponPos.clone().add(kickback);
      weaponRef.current.position.lerp(camera.position.clone().add(finalWeaponPos.applyQuaternion(camera.quaternion)), 0.3);
      
      // Rotational tilt (UP and random side tilt)
      const recoilRot = new THREE.Euler(
        recoilRef.current.x * 1.5, // Pitch (up)
        recoilRef.current.y * 0.5, // Yaw (side)
        recoilRef.current.z * 1.0  // Roll (tilt)
      );
      const targetQuat = camera.quaternion.clone().multiply(new THREE.Quaternion().setFromEuler(recoilRot));
      weaponRef.current.quaternion.slerp(targetQuat, 0.3);
      
      // Apply camera kick with recovery
      if (recoilOffset.current > 0.001) {
        const recovery = recoilOffset.current * 0.15;
        camera.rotation.x -= recovery;
        recoilOffset.current -= recovery;
      } else {
        recoilOffset.current = 0;
      }
      
      // Weapon sway & bobbing
      const time = state.clock.getElapsedTime();
      const horizontalSpeed = Math.sqrt(velocity.current[0]**2 + velocity.current[2]**2);
      const speedFactor = Math.min(horizontalSpeed / MOVEMENT_SPEED, 1);
      
      if (!aim) {
        const bobFreq = speedFactor > 0.1 ? 12 : 2;
        const bobAmp = 0.004 + (0.016 * speedFactor);
        weaponRef.current.position.y += Math.sin(time * bobFreq) * bobAmp;
        weaponRef.current.position.x += Math.cos(time * bobFreq * 0.5) * bobAmp * 0.5;
        weaponRef.current.rotation.x += velocity.current[2] * 0.005;
      }
    }

      frontVector.set(0, 0, Number(moveBackward) - Number(moveForward));
      sideVector.set(Number(moveLeft) - Number(moveRight), 0, 0);

      const camEuler = new THREE.Euler(0, camera.rotation.y, 0);
      const currentSpeed = sprint ? MOVEMENT_SPEED * 1.6 : MOVEMENT_SPEED;
      
      direction
        .subVectors(frontVector, sideVector)
        .normalize()
        .multiplyScalar(currentSpeed)
        .applyEuler(camEuler);

      api.velocity.set(direction.x, velocity.current[1], direction.z);

    if (jump && Math.abs(velocity.current[1]) < 0.05) {
      api.velocity.set(velocity.current[0], JUMP_FORCE, velocity.current[2]);
    }

    // Shooting Logic
    const now = Date.now();
    const shootDelay = fireMode === 'AUTO' ? 100 : 300;
    
    if (shoot && now - lastShootTime.current > shootDelay && ammo > 0 && !isReloading && canShoot.current) {
      if (fireMode === 'SINGLE') canShoot.current = false;
      
      playSound('shoot');
      setAmmo(prev => prev - 1);
      const damage = 100; // One-hit kill for all weapons
      
      // Apply recoil kick
      const recoilAmount = fireMode === 'SINGLE' ? 0.08 : 0.04;
      camera.rotation.x += recoilAmount;
      recoilOffset.current += recoilAmount;

      // Add physical weapon recoil
      recoilVelocity.current.x += recoilAmount * 0.5; // Vertical kick
      recoilVelocity.current.y += (Math.random() - 0.5) * recoilAmount * 0.2; // Horizontal kick
      recoilVelocity.current.z += (Math.random() - 0.5) * recoilAmount * 0.5; // Random tilt

      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
      const spawnPos = camera.position.clone().add(dir.clone().multiplyScalar(1));
      onShoot(spawnPos, dir, team);
      
      raycaster.set(camera.position, dir);
      const intersects = raycaster.intersectObjects(scene.children, true);
      
      for (const intersect of intersects) {
        let obj = intersect.object;
        while (obj) {
          if (obj.name && obj.name.startsWith('bot-')) {
            const parts = obj.name.split('-');
            const botTeam = parts[1] as Team;
            const botId = parseInt(parts[2]);
            
            if (botTeam !== team) {
              const hitEvent = new CustomEvent('entity-hit', { 
                detail: { type: 'bot', team: botTeam, id: botId, damage } 
              });
              window.dispatchEvent(hitEvent);
            }
            break;
          }
          if (obj.name && obj.name.startsWith('tank-')) {
            const parts = obj.name.split('-');
            const tankTeam = parts[1] as Team;
            if (tankTeam !== team) {
              // Tank doesn't have health yet, but we show impact
              window.dispatchEvent(new CustomEvent('bullet-impact', { detail: { pos: intersect.point, team: tankTeam, targetName: obj.name } }));
            }
            break;
          }
          obj = obj.parent as any;
        }
        if (intersect.distance < 100) break;
      }
      
      lastShootTime.current = now;
    }

    if (!shoot) {
      canShoot.current = true;
    }

    // Grenade Logic
    if (grenade && now - lastGrenadeTime.current > 1000 && grenadeCount > 0 && canThrow.current) {
      canThrow.current = false;
      setGrenadeCount(prev => prev - 1);
      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
      const spawnPos = camera.position.clone().add(dir.clone().multiplyScalar(1));
      onThrowGrenade(spawnPos, dir, team);
      lastGrenadeTime.current = now;
    }

    if (!grenade) {
      canThrow.current = true;
    }
  });

  return (
    <>
      <mesh ref={ref as any} name={`player-${team}`} />
      <Weapon weaponRef={weaponRef} />
    </>
  );
};

const MobileControls = () => {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) || window.innerWidth < 1024);
    };
    checkMobile();
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  if (!isMobile) return null;

  const handleAction = (action: string, value: boolean) => {
    window.dispatchEvent(new CustomEvent('mobile-action', { detail: { action, value } }));
  };

  return (
    <div className="fixed inset-0 z-50 pointer-events-none select-none touch-none">
      {/* Movement Buttons - Improved for responsiveness */}
      <div className="absolute bottom-8 left-8 flex flex-col gap-4 pointer-events-auto">
        <div className="flex gap-2">
          <button 
            className="w-20 h-12 bg-blue-600/50 backdrop-blur-lg border border-blue-400/40 rounded-xl flex items-center justify-center active:scale-90 active:bg-blue-500/80 transition-all shadow-2xl touch-none"
            onPointerDown={() => handleAction('sprint', true)}
            onPointerUp={() => handleAction('sprint', false)}
            onPointerLeave={() => handleAction('sprint', false)}
            onPointerCancel={() => handleAction('sprint', false)}
          >
            <span className="text-[12px] font-black text-white uppercase tracking-widest">Chạy</span>
          </button>
          <button 
            className="w-20 h-12 bg-yellow-600/50 backdrop-blur-lg border border-yellow-400/40 rounded-xl flex items-center justify-center active:scale-90 active:bg-yellow-500/80 transition-all shadow-2xl touch-none"
            onPointerDown={() => handleAction('jump', true)}
            onPointerUp={() => handleAction('jump', false)}
            onPointerLeave={() => handleAction('jump', false)}
            onPointerCancel={() => handleAction('jump', false)}
          >
            <span className="text-[12px] font-black text-white uppercase tracking-widest">Nhảy</span>
          </button>
        </div>
        
        <div className="grid grid-cols-3 gap-3">
          <div />
          <button 
            className="w-20 h-20 bg-white/10 backdrop-blur-xl border border-white/30 rounded-3xl flex items-center justify-center active:scale-90 active:bg-white/30 transition-all shadow-2xl touch-none"
            onPointerDown={() => handleAction('moveForward', true)}
            onPointerUp={() => handleAction('moveForward', false)}
            onPointerLeave={() => handleAction('moveForward', false)}
            onPointerCancel={() => handleAction('moveForward', false)}
          >
            <div className="w-0 h-0 border-l-[12px] border-l-transparent border-r-[12px] border-r-transparent border-b-[20px] border-b-white" />
          </button>
          <div />
          
          <button 
            className="w-20 h-20 bg-white/10 backdrop-blur-xl border border-white/30 rounded-3xl flex items-center justify-center active:scale-90 active:bg-white/30 transition-all shadow-2xl touch-none"
            onPointerDown={() => handleAction('moveLeft', true)}
            onPointerUp={() => handleAction('moveLeft', false)}
            onPointerLeave={() => handleAction('moveLeft', false)}
            onPointerCancel={() => handleAction('moveLeft', false)}
          >
            <div className="w-0 h-0 border-t-[12px] border-t-transparent border-b-[12px] border-b-transparent border-r-[20px] border-r-white" />
          </button>
          <button 
            className="w-20 h-20 bg-white/10 backdrop-blur-xl border border-white/30 rounded-3xl flex items-center justify-center active:scale-90 active:bg-white/30 transition-all shadow-2xl touch-none"
            onPointerDown={() => handleAction('moveBackward', true)}
            onPointerUp={() => handleAction('moveBackward', false)}
            onPointerLeave={() => handleAction('moveBackward', false)}
            onPointerCancel={() => handleAction('moveBackward', false)}
          >
            <div className="w-0 h-0 border-l-[12px] border-l-transparent border-r-[12px] border-r-transparent border-t-[20px] border-t-white" />
          </button>
          <button 
            className="w-20 h-20 bg-white/10 backdrop-blur-xl border border-white/30 rounded-3xl flex items-center justify-center active:scale-90 active:bg-white/30 transition-all shadow-2xl touch-none"
            onPointerDown={() => handleAction('moveRight', true)}
            onPointerUp={() => handleAction('moveRight', false)}
            onPointerLeave={() => handleAction('moveRight', false)}
            onPointerCancel={() => handleAction('moveRight', false)}
          >
            <div className="w-0 h-0 border-t-[12px] border-t-transparent border-b-[12px] border-b-transparent border-l-[20px] border-l-white" />
          </button>
        </div>
      </div>

      {/* Action Buttons - Modern Design */}
      <div className="absolute bottom-12 right-12 flex flex-col items-end gap-6 pointer-events-auto">
        <div className="flex gap-6 items-end">
          <button 
            className="w-24 h-24 bg-red-600/40 backdrop-blur-md border-4 border-red-500/30 rounded-full flex items-center justify-center active:scale-90 active:bg-red-600/60 transition-all shadow-2xl shadow-red-900/40"
            onPointerDown={() => handleAction('shoot', true)}
            onPointerUp={() => handleAction('shoot', false)}
            onPointerLeave={() => handleAction('shoot', false)}
          >
            <div className="w-10 h-10 rounded-full border-4 border-white/90" />
          </button>
          <div className="flex flex-col gap-4">
            <button 
              className="w-16 h-16 bg-blue-600/40 backdrop-blur-md border border-blue-500/30 rounded-full flex items-center justify-center active:scale-90 active:bg-blue-600/60 transition-all shadow-xl"
              onPointerDown={() => handleAction('aim', true)}
              onPointerUp={() => handleAction('aim', false)}
              onPointerLeave={() => handleAction('aim', false)}
            >
              <div className="w-6 h-6 border-2 border-white/90 rounded-sm" />
            </button>
            <button 
              className="w-16 h-16 bg-yellow-600/40 backdrop-blur-md border border-yellow-500/30 rounded-full flex items-center justify-center active:scale-90 active:bg-yellow-600/60 transition-all shadow-xl"
              onPointerDown={() => handleAction('reload', true)}
              onPointerUp={() => handleAction('reload', false)}
              onPointerLeave={() => handleAction('reload', false)}
            >
              <div className="text-[10px] font-black text-white">R</div>
            </button>
          </div>
        </div>
        <div className="flex gap-4">
          <button 
            className="px-8 py-4 bg-white/10 backdrop-blur-md border border-white/20 rounded-2xl text-[10px] font-black uppercase tracking-[0.3em] text-white active:bg-white/30 transition-all shadow-lg"
            onPointerDown={() => handleAction('jump', true)}
            onPointerUp={() => handleAction('jump', false)}
            onPointerLeave={() => handleAction('jump', false)}
          >
            Nhảy
          </button>
          <button 
            className="px-8 py-4 bg-white/10 backdrop-blur-md border border-white/20 rounded-2xl text-[10px] font-black uppercase tracking-[0.3em] text-white active:bg-white/30 transition-all shadow-lg"
            onPointerDown={() => handleAction('grenade', true)}
            onPointerUp={() => handleAction('grenade', false)}
            onPointerLeave={() => handleAction('grenade', false)}
          >
            Lựu đạn
          </button>
        </div>
      </div>
    </div>
  );
};

const TouchControls = () => {
  const { camera, gl } = useThree();
  const isDragging = useRef(false);
  const lastX = useRef(0);
  const lastY = useRef(0);

  useEffect(() => {
    const handleTouchStart = (e: TouchEvent) => {
      // Only rotate if touching the right half of the screen
      if (e.touches.length === 1 && e.touches[0].clientX > window.innerWidth / 2) {
        isDragging.current = true;
        lastX.current = e.touches[0].clientX;
        lastY.current = e.touches[0].clientY;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (isDragging.current && e.touches.length === 1) {
        const deltaX = e.touches[0].clientX - lastX.current;
        const deltaY = e.touches[0].clientY - lastY.current;
        
        camera.rotation.y -= deltaX * 0.005;
        camera.rotation.x -= deltaY * 0.005;
        camera.rotation.x = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, camera.rotation.x));
        
        lastX.current = e.touches[0].clientX;
        lastY.current = e.touches[0].clientY;
      }
    };

    const handleTouchEnd = () => {
      isDragging.current = false;
    };

    gl.domElement.addEventListener('touchstart', handleTouchStart);
    gl.domElement.addEventListener('touchmove', handleTouchMove);
    gl.domElement.addEventListener('touchend', handleTouchEnd);

    return () => {
      gl.domElement.removeEventListener('touchstart', handleTouchStart);
      gl.domElement.removeEventListener('touchmove', handleTouchMove);
      gl.domElement.removeEventListener('touchend', handleTouchEnd);
    };
  }, [camera, gl]);

  return null;
};

const HtmlOverlay = ({ ammo, grenades, isReloading, fireMode }: { ammo: number, grenades: number, isReloading: boolean, fireMode: 'AUTO' | 'SINGLE' }) => {
  const [reloadProgress, setReloadProgress] = useState(0);

  useEffect(() => {
    let interval: any;
    if (isReloading) {
      setReloadProgress(0);
      const start = Date.now();
      interval = setInterval(() => {
        const elapsed = Date.now() - start;
        const progress = Math.min((elapsed / 2000) * 100, 100);
        setReloadProgress(progress);
        if (progress >= 100) clearInterval(interval);
      }, 16);
    } else {
      setReloadProgress(0);
    }
    return () => clearInterval(interval);
  }, [isReloading]);

  const isLowAmmo = ammo < 10 && !isReloading;

  return (
    <div className="fixed top-8 right-8 z-10 text-white text-right pointer-events-none select-none">
      <div className="flex flex-col gap-4 items-end bg-black/20 backdrop-blur-sm p-4 border-r-2 border-white/10">
        
        {/* Weapon Name & Fire Mode */}
        <div className="flex flex-col items-end gap-1">
          <div className="text-[10px] font-black uppercase tracking-[0.5em] text-white/40">AK-47 TYPE 56</div>
          <div className="flex items-center gap-2 mt-1">
            <div className={`px-2 py-0.5 text-[9px] font-black uppercase tracking-widest transition-all ${fireMode === 'AUTO' ? 'bg-white text-black' : 'text-white/20 border border-white/5'}`}>
              Auto
            </div>
            <div className={`px-2 py-0.5 text-[9px] font-black uppercase tracking-widest transition-all ${fireMode === 'SINGLE' ? 'bg-white text-black' : 'text-white/20 border border-white/5'}`}>
              Single
            </div>
          </div>
        </div>

        {/* Main Ammo Display */}
        <div className="relative">
          <div className="flex items-baseline gap-2">
            <div className={`text-7xl font-black tabular-nums leading-none tracking-tighter ${isLowAmmo ? 'text-red-500 animate-pulse' : 'text-white'}`}>
              {isReloading ? (
                <span className="text-3xl tracking-normal text-yellow-500">RELOADING</span>
              ) : (
                ammo.toString().padStart(2, '0')
              )}
            </div>
            {!isReloading && (
              <div className="text-2xl font-bold text-white/20 tabular-nums">/ 30</div>
            )}
          </div>
          
          {/* Visual Ammo Bar (dots) */}
          {!isReloading && (
            <div className="flex gap-0.5 mt-2 justify-end">
              {[...Array(30)].map((_, i) => (
                <div 
                  key={i} 
                  className={`w-1 h-3 ${i < ammo ? (isLowAmmo ? 'bg-red-500' : 'bg-white') : 'bg-white/5'}`}
                />
              ))}
            </div>
          )}
        </div>

        {/* Grenade Count */}
        <div className="flex items-center gap-3">
          <div className="text-[10px] font-black uppercase tracking-[0.3em] text-white/40">Lựu đạn [F]</div>
          <div className="flex gap-1">
            {[...Array(3)].map((_, i) => (
              <div key={i} className={`w-3 h-3 rounded-full ${i < grenades ? 'bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.5)]' : 'bg-white/5'}`} />
            ))}
          </div>
        </div>

        {/* Reload Progress Bar */}
        {isReloading && (
          <div className="w-full h-1.5 bg-white/5 border border-white/10 relative overflow-hidden">
            <div 
              className="h-full bg-yellow-500 transition-all duration-75" 
              style={{ width: `${reloadProgress}%` }}
            />
          </div>
        )}
        
        {/* Controls Hint */}
        <div className="flex flex-col gap-1 text-[9px] font-bold uppercase tracking-[0.2em] text-white/30">
          <div className="flex gap-4">
            <span>[WASD] Di chuyển</span>
            <span>[Chuột Trái] Bắn</span>
            <span>[G] Chế độ</span>
          </div>
          <div className="flex gap-4">
            <span>[R] Nạp đạn</span>
            <span>[F] Lựu đạn</span>
            <span>[E] Vào/Thoát Xe Tăng</span>
          </div>
        </div>
      </div>
    </div>
  );
};

const Bullet = ({ position, direction, team }: { position: THREE.Vector3, direction: THREE.Vector3, team: Team }) => {
  const [ref, api] = useSphere(() => ({
    mass: 0.05,
    position: [position.x, position.y, position.z],
    velocity: [direction.x * BULLET_SPEED, direction.y * BULLET_SPEED, direction.z * BULLET_SPEED],
    args: [0.15],
    onCollide: (e) => {
      const impactPos = new THREE.Vector3(...pos.current);
      window.dispatchEvent(new CustomEvent('bullet-impact', { detail: { pos: impactPos, team, targetName: e.body.name } }));
      
      // Damage logic
      const targetName = e.body.name;
      if (targetName) {
        if (targetName.startsWith('bot-')) {
          const parts = targetName.split('-');
          const botTeam = parts[1] as Team;
          const botId = parseInt(parts[2]);
          // Only damage if on different team
          if (botTeam !== team) {
            window.dispatchEvent(new CustomEvent('entity-hit', { 
              detail: { type: 'bot', team: botTeam, id: botId, damage: 25, currentPos: pos.current } 
            }));
          }
        } else if (targetName === 'player') {
          // Only damage player if bullet is from enemy team
          if (team === 'RED') {
            window.dispatchEvent(new CustomEvent('entity-hit', { detail: { type: 'player', damage: 10 } }));
          }
        } else if (targetName.startsWith('tank-')) {
          // Only damage tank if bullet is from enemy team
          if (team === 'RED') {
            window.dispatchEvent(new CustomEvent('entity-hit', { detail: { type: 'tank', damage: 5 } }));
          }
        }
      }
    }
  }));

  const pos = useRef<[number, number, number]>([0, 0, 0]);
  useEffect(() => {
    const unsubscribe = api.position.subscribe(v => pos.current = v);
    return () => unsubscribe();
  }, [api.position]);

  const rotation = useMemo(() => new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize())), [direction]);

  return (
    <group ref={ref as any}>
      <mesh rotation={rotation}>
        <boxGeometry args={[0.04, 0.5, 0.04]} />
        <meshBasicMaterial color={team === 'RED' ? '#ffcc00' : '#00ff00'} />
      </mesh>
    </group>
  );
};

const MuzzleFlash = ({ position, direction }: { position: THREE.Vector3, direction: THREE.Vector3 }) => {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(false), 50);
    return () => clearTimeout(timer);
  }, []);

  if (!visible) return null;

  return (
    <group position={position} rotation={new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction))}>
      <mesh position={[0, 0, 0.2]}>
        <sphereGeometry args={[0.2, 4, 4]} />
        <meshBasicMaterial color="#ffaa00" transparent opacity={0.6} />
      </mesh>
    </group>
  );
};

const Spark = ({ position, color }: { position: THREE.Vector3, color: string }) => {
  const meshRef = useRef<THREE.Mesh>(null);
  const velocity = useMemo(() => new THREE.Vector3(
    (Math.random() - 0.5) * 5,
    Math.random() * 5,
    (Math.random() - 0.5) * 5
  ), []);
  const gravity = -9.81;
  const startTime = useRef(Date.now());

  useFrame((_, delta) => {
    if (!meshRef.current) return;
    const elapsed = (Date.now() - startTime.current) / 1000;
    if (elapsed > 1) return;

    velocity.y += gravity * delta;
    meshRef.current.position.x += velocity.x * delta;
    meshRef.current.position.y += velocity.y * delta;
    meshRef.current.position.z += velocity.z * delta;
    meshRef.current.scale.multiplyScalar(0.95);
  });

  return (
    <mesh ref={meshRef} position={position}>
      <sphereGeometry args={[0.02, 3, 3]} />
      <meshBasicMaterial color={color} />
    </mesh>
  );
};

const Grenade = ({ position, direction, team, onExplode }: { position: THREE.Vector3, direction: THREE.Vector3, team: Team, onExplode: (pos: THREE.Vector3) => void }) => {
  const [ref, api] = useSphere(() => ({
    mass: 1,
    position: [position.x, position.y, position.z],
    velocity: [direction.x * 15, direction.y * 15 + 5, direction.z * 15],
    args: [0.15],
    linearDamping: 0.5,
    restitution: 0.6,
  }));

  const pos = useRef(new THREE.Vector3());
  const onExplodeRef = useRef(onExplode);
  
  useEffect(() => {
    onExplodeRef.current = onExplode;
  }, [onExplode]);

  useEffect(() => api.position.subscribe(p => pos.current.set(p[0], p[1], p[2])), [api.position]);

  useEffect(() => {
    const timer = setTimeout(() => {
      onExplodeRef.current(pos.current.clone());
    }, 3000); // Reduced fuse time for better gameplay
    return () => clearTimeout(timer);
  }, []); // Empty dependency array to ensure it only runs once

  return (
    <mesh ref={ref as any}>
      <sphereGeometry args={[0.15, 6, 6]} />
      <meshBasicMaterial color="#14532d" />
    </mesh>
  );
};

const Explosion = ({ position }: { position: THREE.Vector3 }) => {
  const [visible, setVisible] = useState(true);
  const particles = useMemo(() => {
    return [...Array(3)].map((_, i) => ({
      id: i,
      offset: new THREE.Vector3(
        (Math.random() - 0.5) * 2,
        Math.random() * 2,
        (Math.random() - 0.5) * 2
      ),
      size: 1 + Math.random() * 2
    }));
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setVisible(false), 600);
    return () => clearTimeout(timer);
  }, []);

  if (!visible) return null;

  return (
    <group position={position}>
      <mesh geometry={explosionSphereGeo} material={explosionCoreMat} scale={2} />
      {particles.map(p => (
        <mesh key={p.id} position={p.offset} geometry={explosionSphereGeo} material={explosionParticleMat} scale={p.size} />
      ))}
    </group>
  );
};

const SmokeCloud = ({ position }: { position: THREE.Vector3 }) => {
  const [visible, setVisible] = useState(true);
  const particles = useMemo(() => {
    return [...Array(2)].map((_, i) => ({
      id: i,
      offset: new THREE.Vector3(
        (Math.random() - 0.5) * 4,
        Math.random() * 3,
        (Math.random() - 0.5) * 4
      ),
      size: 2 + Math.random() * 3
    }));
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setVisible(false), 2500);
    return () => clearTimeout(timer);
  }, []);

  if (!visible) return null;

  return (
    <group position={position}>
      {particles.map(p => (
        <Billboard key={p.id} position={p.offset}>
          <mesh geometry={smokePlaneGeo} material={smokeMat} scale={p.size} />
        </Billboard>
      ))}
    </group>
  );
};

const Medkit = ({ position, onPickup }: { position: [number, number, number], onPickup: () => void }) => {
  const [ref] = useBox(() => ({
    type: 'Static',
    position,
    args: [0.6, 0.4, 0.6],
    onCollide: (e) => {
      if (e.contact.bi.name === 'player' || e.contact.bj.name === 'player') {
        onPickup();
      }
    }
  }));

  const groupRef = useRef<THREE.Group>(null);
  useFrame((state) => {
    if (groupRef.current) {
      groupRef.current.rotation.y += 0.02;
      groupRef.current.position.y = position[1] + Math.sin(state.clock.elapsedTime * 2) * 0.1;
    }
  });

  return (
    <group ref={ref as any}>
      <group ref={groupRef}>
        <mesh>
          <boxGeometry args={[0.6, 0.4, 0.6]} />
          <meshBasicMaterial color="white" />
        </mesh>
        {/* Red Cross */}
        <mesh position={[0, 0.21, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[0.4, 0.1]} />
          <meshBasicMaterial color="red" />
        </mesh>
        <mesh position={[0, 0.21, 0]} rotation={[-Math.PI / 2, 0, Math.PI / 2]}>
          <planeGeometry args={[0.4, 0.1]} />
          <meshBasicMaterial color="red" />
        </mesh>
      </group>
    </group>
  );
};

const Cutscene = ({ active }: { active: boolean }) => {
  const { camera } = useThree();
  const progress = useRef(0);
  
  useFrame((state, delta) => {
    if (!active) {
      progress.current = 0;
      return;
    }
    
    progress.current += delta * 0.15; // Slow cinematic movement
    const p = Math.min(progress.current, 1);
    
    // Cinematic camera path: Start from the gate crash, then move to the palace rooftop to see the helicopter
    const startPos = new THREE.Vector3(0, 4, 10);   // Low angle at the gate
    const midPos = new THREE.Vector3(0, 18, -15);   // Rooftop edge view
    const endPos = new THREE.Vector3(0, 22, -35);   // High rooftop view following the heli
    
    let currentPos = new THREE.Vector3();
    let lookAtPos = new THREE.Vector3();

    if (p < 0.4) {
      // Phase 1: Focus on the gate crash
      const localP = p / 0.4;
      currentPos.lerpVectors(startPos, midPos, localP);
      lookAtPos.set(0, 2, -15); // Look at the gate
    } else {
      // Phase 2: Focus on the helicopter on the roof
      const localP = (p - 0.4) / 0.6;
      currentPos.lerpVectors(midPos, endPos, localP);
      // Look towards the palace roof where the heli is
      lookAtPos.set(0, 15 + localP * 20, -40 - localP * 100); 
    }
    
    camera.position.copy(currentPos);
    camera.lookAt(lookAtPos);
  });

  if (!active) return null;

  return (
    <Html fullscreen>
      <div className="w-full h-full flex flex-col justify-between pointer-events-none z-50">
        <motion.div 
          initial={{ y: -100 }}
          animate={{ y: 0 }}
          className="h-32 bg-black w-full border-b border-yellow-600/30" 
        />
        <div className="flex-1 flex flex-col items-center justify-center bg-black/20">
          <motion.div
            initial={{ opacity: 0, scale: 0.8 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: 1, duration: 2 }}
            className="text-white text-5xl font-serif italic tracking-[0.3em] text-center drop-shadow-[0_0_15px_rgba(255,255,255,0.5)]"
          >
            TIẾN VÀO DINH ĐỘC LẬP
          </motion.div>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 3, duration: 1 }}
            className="text-yellow-500 text-xl mt-8 tracking-widest uppercase font-light"
          >
            30 THÁNG 4 NĂM 1975
          </motion.div>
        </div>
        <motion.div 
          initial={{ y: 100 }}
          animate={{ y: 0 }}
          className="h-32 bg-black w-full border-t border-yellow-600/30" 
        />
      </div>
    </Html>
  );
};

const GameScene = React.memo(({ 
  gameStarted,
  victory, 
  isCutsceneActive,
  gateRammed, 
  tankActive, 
  isDrivingTank, 
  handleHitGate, 
  handleShoot, 
  handleThrowGrenade, 
  playerPos, 
  playerTeam, 
  setWeaponState, 
  bullets, 
  grenades, 
  handleExplode, 
  explosions, 
  debris, 
  sparks, 
  muzzleFlashes, 
  smokeClouds, 
  medkits, 
  handlePickupMedkit, 
  bots, 
  botPositions,
  tankPos,
  sceneRef
}: any) => {
  const { scene } = useThree();
  useEffect(() => {
    sceneRef.current = scene;
  }, [scene, sceneRef]);

  return (
    <Physics 
      gravity={[0, -9.81, 0]} 
      tolerance={0.1} 
      iterations={3} 
      allowSleep={true}
      broadphase="SAP"
      defaultContactMaterial={{ friction: 1.0, restitution: 0.1, contactEquationStiffness: 1e5 }}
    >
      <Ground />
      <IndependencePalace victory={victory} gateRammed={gateRammed} />
      <Gate rammed={gateRammed} victory={victory} isCutsceneActive={isCutsceneActive} />
      <Cutscene active={isCutsceneActive} />
      
      {/* Trees around the palace and battlefield */}
      <Tree position={[-25, 0, -25]} />
      <Tree position={[25, 0, -25]} />
      <Tree position={[-30, 0, -10]} />
      <Tree position={[30, 0, -10]} />
      <Tree position={[-35, 0, 10]} />
      <Tree position={[35, 0, 10]} />
      <Tree position={[-20, 0, 30]} />
      <Tree position={[20, 0, 30]} />
      <Tree position={[-45, 0, -40]} />
      <Tree position={[45, 0, -40]} />
      <Tree position={[-50, 0, 0]} />
      <Tree position={[50, 0, 0]} />
      <Tree position={[-40, 0, 50]} />
      <Tree position={[40, 0, 50]} />
      {tankActive && (
        <Tank 
          active={tankActive} 
          isControlling={isDrivingTank && !isCutsceneActive} 
          isCutsceneActive={isCutsceneActive}
          onHitGate={() => handleHitGate(new THREE.Vector3(0, 2, -15))} 
          onUpdatePos={(p) => { tankPos.current = p; }}
          onShoot={handleShoot}
          team={playerTeam}
          gameStarted={gameStarted}
        />
      )}
      {!isDrivingTank && (
        <Player 
          onShoot={handleShoot} 
          onThrowGrenade={handleThrowGrenade} 
          playerPosRef={playerPos} 
          team={playerTeam} 
          onWeaponUpdate={setWeaponState} 
          initialPosition={tankActive ? [tankPos.current[0], tankPos.current[1] + 2, tankPos.current[2] + 5] : [0, 2, 10]}
          isCutsceneActive={isCutsceneActive}
          gameStarted={gameStarted}
        />
      )}
      {bullets.map((b: any) => (
        <Bullet key={b.id} position={b.pos} direction={b.dir} team={b.team} />
      ))}
      {grenades.map((g: any) => (
        <Grenade key={g.id} position={g.pos} direction={g.dir} team={g.team} onExplode={(pos) => handleExplode(g.id, pos, g.team)} />
      ))}
      {explosions.map((e: any) => (
        <Explosion key={e.id} position={e.pos} />
      ))}
      {debris.map((d: any) => (
        <Debris key={d.id} position={d.pos} color={d.color} />
      ))}
      {sparks.map((s: any) => (
        <Spark key={s.id} position={s.pos} color={s.color} />
      ))}
      {muzzleFlashes.map((f: any) => (
        <MuzzleFlash key={f.id} position={f.pos} direction={f.dir} />
      ))}
      {smokeClouds.map((s: any) => (
        <SmokeCloud key={s.id} position={s.pos} />
      ))}
      {medkits.map((m: any) => (
        <Medkit key={m.id} position={m.pos} onPickup={() => handlePickupMedkit(m.id)} />
      ))}
      {!victory && bots.map((b: any) => (
        <Bot 
          key={b.id} 
          id={b.id} 
          position={b.pos} 
          team={b.team} 
          onShoot={handleShoot} 
          bots={bots}
          botPositions={botPositions}
          playerPos={playerPos}
          health={b.health}
          playerTeam={playerTeam}
          gameStarted={gameStarted}
        />
      ))}
      
      {/* Additional tactical obstacles - Cleared from the center path */}
      <Box position={[10, 1, -5]} args={[2, 2, 2]} color="#444" />
      <Box position={[-10, 1, -5]} args={[2, 2, 2]} color="#444" />
      <Box position={[8, 1, 5]} args={[3, 2, 1]} color="#555" />
      <Box position={[-8, 1, 5]} args={[3, 2, 1]} color="#555" />
      <Box position={[15, 1, 15]} args={[4, 2, 1]} color="#333" />
      <Box position={[-15, 1, 15]} args={[4, 2, 1]} color="#333" />
    </Physics>
  );
});

export default function App() {
  const [isLocked, setIsLocked] = useState(false);

  useEffect(() => {
    const handleLockChange = () => {
      setIsLocked(!!document.pointerLockElement);
    };
    document.addEventListener('pointerlockchange', handleLockChange);
    return () => document.removeEventListener('pointerlockchange', handleLockChange);
  }, []);

  const handleLockMouse = () => {
    const canvas = document.querySelector('canvas');
    if (canvas) {
      canvas.requestPointerLock();
    }
  };

  const [bullets, setBullets] = useState<{ id: number, pos: THREE.Vector3, dir: THREE.Vector3, team: Team }[]>([]);
  const [grenades, setGrenades] = useState<{ id: number, pos: THREE.Vector3, dir: THREE.Vector3, team: Team }[]>([]);
  const [explosions, setExplosions] = useState<{ id: number, pos: THREE.Vector3 }[]>([]);
  const [smokeClouds, setSmokeClouds] = useState<{ id: number, pos: THREE.Vector3 }[]>([]);
  const [bots, setBots] = useState<Entity[]>([
    // Enemy (RED) - Some inside, some outside gate (-15)
    { id: 1, pos: [3, 1, -10], team: 'RED', health: 100 },  // Outside gate
    { id: 2, pos: [-3, 1, -12], team: 'RED', health: 100 }, // Outside gate
    { id: 3, pos: [8, 1, -11], team: 'RED', health: 100 },  // Outside gate
    { id: 4, pos: [-8, 1, -10], team: 'RED', health: 100 }, // Outside gate
    { id: 5, pos: [5, 1, -35], team: 'RED', health: 100 },  // Inside palace
    { id: 6, pos: [-5, 1, -35], team: 'RED', health: 100 }, // Inside palace
    
    // Allies (BLUE)
    { id: 7, pos: [10, 1, 10], team: 'BLUE', health: 100 },
    { id: 8, pos: [-10, 1, 15], team: 'BLUE', health: 100 },
    { id: 9, pos: [0, 1, 25], team: 'BLUE', health: 100 },
  ]);
  const [score, setScore] = useState(0);
  const [health, setHealth] = useState(100);
  const [tankHealth, setTankHealth] = useState(500);
  const [showDamageFlash, setShowDamageFlash] = useState(false);
  const [muzzleFlashes, setMuzzleFlashes] = useState<{ id: number, pos: THREE.Vector3, dir: THREE.Vector3 }[]>([]);
  const [sparks, setSparks] = useState<{ id: number, pos: THREE.Vector3, color: string }[]>([]);
  const [gameStarted, setGameStarted] = useState(true);
  const [gameOver, setGameOver] = useState(false);
  const playerPos = useRef<[number, number, number]>([0, 2, 10]);
  const [playerTeam, setPlayerTeam] = useState<Team>('BLUE');
  const [tankActive, setTankActive] = useState(false);
  const [tankSpawned, setTankSpawned] = useState(false);
  const [isDrivingTank, setIsDrivingTank] = useState(false);
  const [gateRammed, setGateRammed] = useState(false);
  const [victory, setVictory] = useState(false);
  const [isCutsceneActive, setIsCutsceneActive] = useState(false);
  const [debris, setDebris] = useState<{ id: number, pos: [number, number, number], color: string }[]>([]);
  const [medkits, setMedkits] = useState<{ id: number, pos: [number, number, number] }[]>([]);
  const [isHealing, setIsHealing] = useState(false);
  const [isNearTank, setIsNearTank] = useState(false);
  const [isAudioOn, setIsAudioOn] = useState(false);
  
  // Initialize sounds
  useEffect(() => {
    Object.keys(sounds).forEach(name => {
      if (!audioInstances[name]) {
        audioInstances[name] = new Audio(sounds[name as keyof typeof sounds]);
        if (name === 'tank') {
          audioInstances[name].loop = true;
          audioInstances[name].volume = 0.1;
        } else if (name === 'ambient') {
          audioInstances[name].loop = true;
          audioInstances[name].volume = 0.05;
        } else {
          audioInstances[name].volume = 0.25;
        }
      }
    });
  }, []);

  const botPositions = useRef<Record<number, [number, number, number]>>({});
  const tankPos = useRef<[number, number, number]>([0, 1.5, 40]);

  // Weapon State for HUD
  const [weaponState, setWeaponState] = useState({
    ammo: 30,
    fireMode: 'AUTO' as 'AUTO' | 'SINGLE',
    isReloading: false,
    grenades: 3
  });

  const sceneRef = useRef<THREE.Scene | null>(null);
  const raycaster = useMemo(() => new THREE.Raycaster(), []);

  useEffect(() => {
    if (score >= 800 && !tankSpawned) {
      setTankActive(true);
      setTankSpawned(true);
      setIsDrivingTank(true); // Automatically put player in tank
      playSound('victory');
    }
  }, [score, tankSpawned]);

  useEffect(() => {
    const handleEntityHit = (e: any) => {
      const { type, team, id, damage = 25, currentPos } = e.detail;
      playSound('hit');
      
      if (type === 'bot') {
        setBots(prev => {
          const botToHit = prev.find(b => b.id === id && b.team === team);
          if (!botToHit) return prev;

          const newHealth = botToHit.health - damage;
          if (newHealth <= 0) {
            if (team === 'RED') {
              setScore(s => s + 100);
            }
            const explosionPos = currentPos ? new THREE.Vector3(...currentPos) : new THREE.Vector3(...botToHit.pos);
            const explosionId = getUniqueId();
            setExplosions(prev => [...prev.slice(-MAX_EXPLOSIONS + 1), { id: explosionId, pos: explosionPos }]);
            setTimeout(() => {
              setExplosions(prev => prev.filter(e => e.id !== explosionId));
            }, 1000);
            
            // Spawn medkit with 30% chance
            if (Math.random() < 0.3) {
              setMedkits(prevM => [...prevM, { id: getUniqueId(), pos: [explosionPos.x, 0.2, explosionPos.z] }]);
            }

            // Check if we can respawn (limit troop count)
            const teamCount = prev.filter(b => b.team === team).length;
            if (teamCount <= MAX_BOTS_PER_TEAM) {
              setTimeout(() => {
                setBots(current => {
                  if (current.filter(b => b.team === team).length >= MAX_BOTS_PER_TEAM) return current;
                  
                  // Tactical respawn
                  let spawnZ = 0;
                  if (team === 'RED') {
                    // Enemy spawns near palace or gate
                    spawnZ = -15 - Math.random() * 30;
                  } else {
                    // Allies spawn near player start
                    spawnZ = 10 + Math.random() * 20;
                  }

                  return [...current, { 
                    id: getUniqueId(), 
                    pos: [(Math.random() - 0.5) * 40, 1, spawnZ],
                    team: team,
                    health: 100
                  }];
                });
              }, 4000);
            }
            delete botPositions.current[id];
            return prev.filter(b => b.id !== id);
          }
          
          return prev.map(bot => bot.id === id && bot.team === team ? { ...bot, health: newHealth } : bot);
        });
      } else if (type === 'player') {
        setShowDamageFlash(true);
        setTimeout(() => setShowDamageFlash(false), 150);
        setHealth(prev => {
          const newHealth = Math.max(0, prev - damage);
          if (newHealth <= 0) {
            setGameOver(true);
          }
          return newHealth;
        });
      } else if (type === 'tank') {
        setTankHealth(prev => Math.max(0, prev - damage));
      }
    };

    window.addEventListener('entity-hit', handleEntityHit);
    
    const handleImpact = (e: any) => {
      const { pos, team, targetName } = e.detail;
      let color = team === 'RED' ? '#ffaa00' : '#00ffaa';
      
      if (targetName) {
        if (targetName.includes('metal') || targetName.includes('tank') || targetName.includes('gate')) {
          color = '#ff8800'; // Orange for metal
        } else if (targetName.includes('concrete') || targetName.includes('ground') || targetName.includes('building')) {
          color = '#aaaaaa'; // Grey for concrete
        }
      }
      
      playSpatialSound('hit', [pos.x, pos.y, pos.z], playerPos.current, 30);
      
      const newSparks = [];
      for(let i=0; i<4; i++) {
        newSparks.push({ id: getUniqueId(), pos, color });
      }
      setSparks(prev => [...prev.slice(-20), ...newSparks]);
      
      setTimeout(() => {
        setSparks(prev => prev.filter(s => !newSparks.find(ns => ns.id === s.id)));
      }, 500);
    };

    window.addEventListener('bullet-impact', handleImpact);
    
    return () => {
      window.removeEventListener('entity-hit', handleEntityHit);
      window.removeEventListener('bullet-impact', handleImpact);
    };
  }, []);

  // Bot shooting logic - Optimized frequency
  useEffect(() => {
    const interval = setInterval(() => {
      if (!gameStarted || gameOver) return;
      
      // Only process a subset of bots each tick to spread load
      const botsToProcess = bots.filter(() => Math.random() > 0.5);
      
      botsToProcess.forEach(bot => {
        // Target player or tank
        if (bot.team !== playerTeam) {
          const bPos = botPositions.current[bot.id] || bot.pos;
          const playerDist = new THREE.Vector3(...bPos).distanceTo(new THREE.Vector3(...playerPos.current));
          const tankDist = tankActive ? new THREE.Vector3(...bPos).distanceTo(new THREE.Vector3(...tankPos.current)) : Infinity;
          
          if (tankActive && tankDist < playerDist && tankDist < 30) {
            if (Math.random() > 0.9) {
              window.dispatchEvent(new CustomEvent('entity-hit', { detail: { type: 'tank', damage: 10 } }));
            }
          } else if (playerDist < 25 && Math.random() > 0.8) {
            window.dispatchEvent(new CustomEvent('entity-hit', { detail: { type: 'player' } }));
          }
        }
        
        // Target other bots - Limit nested loop frequency
        if (Math.random() > 0.7) {
          bots.forEach(otherBot => {
            if (bot.team !== otherBot.team) {
              const bPos = botPositions.current[bot.id] || bot.pos;
              const oPos = botPositions.current[otherBot.id] || otherBot.pos;
              const dist = new THREE.Vector3(...bPos).distanceTo(new THREE.Vector3(...oPos));
              if (dist < 20 && Math.random() > 0.8) {
                window.dispatchEvent(new CustomEvent('entity-hit', { 
                  detail: { type: 'bot', team: otherBot.team, id: otherBot.id } 
                }));
              }
            }
          });
        }
      });
    }, 1000); // Increased interval
    
    return () => clearInterval(interval);
  }, [gameStarted, gameOver, bots, playerTeam, tankActive]);

  // Ambient explosions for atmosphere
  useEffect(() => {
    const interval = setInterval(() => {
      if (!gameStarted || gameOver) return;
      
      if (Math.random() > 0.7) {
        const x = (Math.random() - 0.5) * 100;
        const z = (Math.random() - 0.5) * 100 - 20; // Focus more on the palace area
        const pos = new THREE.Vector3(x, 0, z);
        
        const id = getUniqueId();
        setExplosions(prev => [...prev.slice(-MAX_EXPLOSIONS + 1), { id, pos }]);
        setSmokeClouds(prev => [...prev.slice(-MAX_SMOKE_CLOUDS + 1), { id, pos }]);
        
        // Trigger screen shake for ambient explosion
        window.dispatchEvent(new CustomEvent('bullet-impact', { detail: { pos, team: 'RED', targetName: 'concrete-ground' } }));

        setTimeout(() => {
          setExplosions(prev => prev.filter(e => e.id !== id));
          setSmokeClouds(prev => prev.filter(s => s.id !== id));
        }, 3000);
      }
    }, 2000);
    
    return () => clearInterval(interval);
  }, [gameStarted, gameOver]);

  useEffect(() => {
    const ambientSound = audioInstances['ambient'];
    if (ambientSound) {
      ambientSound.loop = true;
      if (gameStarted && !gameOver && isAudioOn) {
        ambientSound.play().catch(() => {});
      } else {
        ambientSound.pause();
      }
    }
  }, [gameStarted, gameOver, isAudioOn]);

  useEffect(() => {
    const tankSound = audioInstances['tank'];
    if (tankSound) {
      tankSound.loop = true;
      if (isDrivingTank && !gameOver && isAudioOn) {
        tankSound.play().catch(() => {});
      } else {
        tankSound.pause();
      }
    }
    return () => {
      if (tankSound) tankSound.pause();
    };
  }, [isDrivingTank, gameOver, isAudioOn]);

  useEffect(() => {
    const interval = setInterval(() => {
      if (tankActive && !gameOver && !victory) {
        const dist = new THREE.Vector3(...playerPos.current).distanceTo(new THREE.Vector3(...tankPos.current));
        setIsNearTank(!isDrivingTank && dist < 8);
      } else {
        setIsNearTank(false);
      }
    }, 200);
    return () => clearInterval(interval);
  }, [tankActive, isDrivingTank, gameOver, victory, gateRammed]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'KeyE' && tankActive && !gameOver && !victory) {
        if (isDrivingTank) {
          setIsDrivingTank(false);
        } else {
          const dist = new THREE.Vector3(...playerPos.current).distanceTo(new THREE.Vector3(...tankPos.current));
          if (dist < 12) {
            setIsDrivingTank(true);
            playSound('reload'); // Use reload sound as a placeholder for entering tank
          }
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [tankActive, isDrivingTank, gameOver, victory]);

  const handleHitGate = (pos: THREE.Vector3) => {
    if (gateRammed) return;
    playSpatialSound('crash', [pos.x, pos.y, pos.z], playerPos.current);
    playSpatialSound('explosion', [pos.x, pos.y, pos.z], playerPos.current, 100);
    setGateRammed(true);
    setIsCutsceneActive(true);
    
    // Dispatch event for screen shake
    window.dispatchEvent(new CustomEvent('gate-rammed'));
    
    setTimeout(() => {
      setIsCutsceneActive(false);
      setVictory(true);
      playSound('victory');
    }, 8000);
    
    // Spawn more debris for a bigger impact
    const newDebris = [];
    for (let i = 0; i < 30; i++) {
      newDebris.push({
        id: getUniqueId(),
        pos: [pos.x + (Math.random() - 0.5) * 15, pos.y + Math.random() * 8, pos.z + (Math.random() - 0.5) * 5] as [number, number, number],
        color: i % 3 === 0 ? '#444' : (i % 3 === 1 ? '#111' : '#ffaa00') // Add some orange "sparks" debris
      });
    }
    setDebris(prev => [...prev, ...newDebris]);
    
    // Multiple explosions for a chain reaction feel
    const newExplosions = [];
    const newSmoke = [];
    for (let i = 0; i < 5; i++) {
      const offsetPos = new THREE.Vector3(
        pos.x + (Math.random() - 0.5) * 10,
        pos.y + (Math.random() - 0.5) * 5,
        pos.z + (Math.random() - 0.5) * 5
      );
      newExplosions.push({ id: getUniqueId(), pos: offsetPos });
      newSmoke.push({ id: getUniqueId(), pos: offsetPos });
    }
    setExplosions(prev => [...prev, ...newExplosions]);
    setSmokeClouds(prev => [...prev, ...newSmoke]);

    // Damage nearby enemies
    bots.forEach(bot => {
      const bPos = botPositions.current[bot.id] || bot.pos;
      const dist = new THREE.Vector3(...bPos).distanceTo(pos);
      if (dist < 15) { // Large radius for gate explosion
        const damage = 100; // One-hit kill for bots
        window.dispatchEvent(new CustomEvent('entity-hit', { 
          detail: { type: 'bot', team: bot.team, id: bot.id, damage, currentPos: bPos } 
        }));
      }
    });
  };

  const handleShoot = (pos: THREE.Vector3, dir: THREE.Vector3, team: Team, isTankShell = false) => {
    const id = getUniqueId();
    setBullets(prev => [...prev, { id, pos, dir, team }]);
    
    playSpatialSound('shoot', [pos.x, pos.y, pos.z], playerPos.current);
    
    // Add muzzle flash
    setMuzzleFlashes(prev => [...prev, { id, pos, dir }]);
    setTimeout(() => {
      setMuzzleFlashes(prev => prev.filter(f => f.id !== id));
    }, 50);

    if (isTankShell && sceneRef.current) {
      playSpatialSound('explosion', [pos.x, pos.y, pos.z], playerPos.current);
      // Tank shell logic: raycast for impact
      raycaster.set(pos, dir);
      const intersects = raycaster.intersectObjects(sceneRef.current.children, true);
      if (intersects.length > 0) {
        const impactPos = intersects[0].point;
        const id = getUniqueId();
        setExplosions(prev => [...prev.slice(-MAX_EXPLOSIONS + 1), { id, pos: impactPos }]);
        setSmokeClouds(prev => [...prev.slice(-MAX_SMOKE_CLOUDS + 1), { id, pos: impactPos }]);
        setTimeout(() => {
          setExplosions(prev => prev.filter(e => e.id !== id));
          setSmokeClouds(prev => prev.filter(s => s.id !== id));
        }, 3000);
        
        // Area damage
        bots.forEach(bot => {
          const bPos = botPositions.current[bot.id] || bot.pos;
          const dist = new THREE.Vector3(...bPos).distanceTo(impactPos);
          if (dist < 12) { // Increased radius for tank shell
            window.dispatchEvent(new CustomEvent('entity-hit', { 
              detail: { type: 'bot', team: bot.team, id: bot.id, damage: 100 } 
            }));
          }
        });
      }
    }

    setTimeout(() => {
      setBullets(prev => prev.filter(b => b.id !== id));
    }, BULLET_LIFETIME);
  };

  const handleThrowGrenade = (pos: THREE.Vector3, dir: THREE.Vector3, team: Team) => {
    setGrenades(prev => [...prev, { id: getUniqueId(), pos, dir, team }]);
  };

  const handleExplode = useCallback((id: number, pos: THREE.Vector3, team: Team) => {
    playSpatialSound('explosion', [pos.x, pos.y, pos.z], playerPos.current);
    setGrenades(prev => prev.filter(g => g.id !== id));
    
    const explosionId = getUniqueId();
    setExplosions(prev => [...prev.slice(-MAX_EXPLOSIONS + 1), { id: explosionId, pos }]);
    setSmokeClouds(prev => [...prev.slice(-MAX_SMOKE_CLOUDS + 1), { id: explosionId, pos }]);
    
    setTimeout(() => {
      setExplosions(prev => prev.filter(e => e.id !== explosionId));
      setSmokeClouds(prev => prev.filter(s => s.id !== explosionId));
    }, 3000);

    // Damage logic
    bots.forEach(bot => {
      const bPos = botPositions.current[bot.id] || bot.pos;
      const dist = new THREE.Vector3(...bPos).distanceTo(pos);
      if (dist < 8) { // Explosion radius
        const damage = 100; // One-hit kill for bots
        window.dispatchEvent(new CustomEvent('entity-hit', { 
          detail: { type: 'bot', team: bot.team, id: bot.id, damage, currentPos: bPos } 
        }));
      }
    });

    const playerDist = new THREE.Vector3(...playerPos.current).distanceTo(pos);
    if (playerDist < 8) { // Increased radius
      const damage = Math.max(10, 80 * (1 - playerDist / 8));
      window.dispatchEvent(new CustomEvent('entity-hit', { detail: { type: 'player', damage } }));
    }
  }, [bots]);

  const handlePickupMedkit = (id: number) => {
    setMedkits(prev => prev.filter(m => m.id !== id));
    setHealth(h => Math.min(100, h + 30));
    setIsHealing(true);
    setTimeout(() => setIsHealing(false), 500);
  };

  const restartGame = () => {
    setScore(0);
    setHealth(100);
    setGameOver(false);
    setGameStarted(false);
    setTankActive(false);
    setIsDrivingTank(false);
    setGateRammed(false);
    setVictory(false);
    setIsCutsceneActive(false);
    setBullets([]);
    setGrenades([]);
    setExplosions([]);
    setDebris([]);
    setMuzzleFlashes([]);
    setSparks([]);
    setSmokeClouds([]);
    setMedkits([]);
    playerPos.current = [0, 2, 10];
    botPositions.current = {};
    setBots([
      // Enemy (RED) - Some inside, some outside gate (-15)
      { id: 1, pos: [3, 1, -10], team: 'RED', health: 100 },  // Outside gate
      { id: 2, pos: [-3, 1, -12], team: 'RED', health: 100 }, // Outside gate
      { id: 3, pos: [8, 1, -11], team: 'RED', health: 100 },  // Outside gate
      { id: 4, pos: [-8, 1, -10], team: 'RED', health: 100 }, // Outside gate
      { id: 5, pos: [5, 1, -35], team: 'RED', health: 100 },  // Inside palace
      { id: 6, pos: [-5, 1, -35], team: 'RED', health: 100 }, // Inside palace
      
      // Allies (BLUE)
      { id: 7, pos: [10, 1, 10], team: 'BLUE', health: 100 },
      { id: 8, pos: [-10, 1, 15], team: 'BLUE', health: 100 },
      { id: 9, pos: [0, 1, 25], team: 'BLUE', health: 100 },
    ]);
  };

  const [isLoading, setIsLoading] = useState(false);

  const startGame = () => {
    // Resume audio context or play silent sound to unlock audio if enabled
    if (isAudioOn) {
      const silent = new Audio();
      silent.play().catch(() => {});
    }
    
    setGameStarted(true);
    // Reset health and score if needed, but they are already initialized
    setHealth(100);
    setScore(0);
  };

  return (
    <div className="w-full h-screen bg-black overflow-hidden font-sans">
      {isLoading && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-black text-white">
          <div className="w-16 h-16 border-4 border-green-500 border-t-transparent rounded-full animate-spin mb-4" />
          <div className="text-xl font-black uppercase tracking-widest animate-pulse">Đang chuẩn bị chiến trường...</div>
        </div>
      )}
      {!isLoading && (
        <>


      {gameOver && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/95 text-white p-8 text-center">
          <h1 className="text-4xl md:text-6xl font-black mb-8 tracking-tighter uppercase italic text-red-600 leading-tight max-w-4xl">
            Bạn đã hy sinh nhưng cuộc giải phóng vẫn tiếp diễn, tiếc là bạn không thể đi tiếp đến chặng đường cuối
          </h1>
          <div className="text-2xl mb-12 opacity-70 uppercase tracking-widest">
            Điểm đạt được: {score}
          </div>
          <button 
            onClick={restartGame}
            className="px-16 py-8 bg-white text-black font-black rounded-none hover:bg-gray-200 transition-all uppercase tracking-tighter text-3xl shadow-[0_0_30px_rgba(255,255,255,0.2)]"
          >
            Tái triển khai
          </button>
        </div>
      )}

      {victory && (
        <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-green-900/90 text-white text-center p-8">
          <h1 className="text-8xl font-black mb-4 tracking-tighter uppercase italic text-yellow-400 animate-bounce">CHIẾN THẮNG!</h1>
          <div className="text-3xl mb-8 font-bold uppercase tracking-widest text-white/90">
            Dinh Độc Lập đã được giải phóng
          </div>
          <div className="text-xl mb-12 max-w-2xl opacity-80 leading-relaxed">
            Bạn đã xuất sắc điều khiển xe tăng húc đổ cổng Dinh, đánh dấu thời khắc lịch sử huy hoàng của dân tộc.
          </div>
          <button 
            onClick={restartGame}
            className="px-16 py-8 bg-yellow-400 text-black font-black rounded-none hover:bg-yellow-300 transition-all uppercase tracking-tighter text-3xl shadow-[0_0_30px_rgba(250,204,21,0.5)]"
          >
            Chơi lại
          </button>
        </div>
      )}

      {isHealing && (
        <>
          <div className="absolute inset-0 z-50 pointer-events-none bg-green-500/20 animate-pulse" />
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-50 text-green-400 font-black text-6xl italic uppercase tracking-tighter animate-bounce pointer-events-none">
            +30 HP
          </div>
        </>
      )}

      {gameStarted && !gameOver && !victory && (
        <>
          {isNearTank && (
            <div className="absolute bottom-1/3 left-1/2 -translate-x-1/2 text-center pointer-events-none z-20">
              <div className="text-white font-black text-3xl uppercase tracking-tighter animate-bounce drop-shadow-[0_5px_5px_rgba(0,0,0,1)]">
                Nhấn <span className="text-yellow-400">[E]</span> để lên xe tăng
              </div>
            </div>
          )}

          {/* Damage Flash Overlay */}
          {showDamageFlash && (
            <div className="fixed inset-0 bg-red-600/40 pointer-events-none z-[100] animate-pulse" />
          )}

          {isDrivingTank && (
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10 pointer-events-none">
              <div className="relative w-32 h-32 border-2 border-green-500/30 rounded-full flex items-center justify-center">
                <div className="absolute top-0 left-1/2 -translate-x-1/2 w-0.5 h-6 bg-green-500/50" />
                <div className="absolute bottom-0 left-1/2 -translate-x-1/2 w-0.5 h-6 bg-green-500/50" />
                <div className="absolute left-0 top-1/2 -translate-y-1/2 w-6 h-0.5 bg-green-500/50" />
                <div className="absolute right-0 top-1/2 -translate-y-1/2 w-6 h-0.5 bg-green-500/50" />
                <div className="w-1 h-1 bg-green-500 rounded-full" />
              </div>
              <div className="mt-4 text-green-500 font-black text-xs uppercase tracking-[0.4em] text-center bg-black/40 px-2 py-1">
                Chế độ thiết giáp
              </div>
            </div>
          )}

          {/* Persistent Lock Button */}
          {window.innerWidth >= 1024 && (
            <button 
              onClick={handleLockMouse}
              className={`fixed top-4 left-4 z-[60] p-3 bg-black/40 backdrop-blur-md border border-white/10 rounded-full transition-all hover:bg-white/10 active:scale-90 pointer-events-auto ${isLocked ? 'opacity-0 hover:opacity-100' : 'opacity-100'}`}
              title="Khóa chuột (Pointer Lock)"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-white">
                <circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/>
              </svg>
            </button>
          )}

          <div className="absolute top-8 left-8 z-10 text-white flex flex-col gap-6">
            <div className="flex items-center gap-6">
              <div className="w-3 h-12 bg-green-600 shadow-[0_0_15px_rgba(22,163,74,0.5)]" />
              <div>
                <div className="text-[10px] uppercase tracking-[0.4em] text-green-400 font-bold mb-1">Quân Giải Phóng</div>
                <div className="text-5xl font-black tabular-nums leading-none">{score.toString().padStart(4, '0')}</div>
              </div>
            </div>
          </div>

          <div className="absolute bottom-8 left-8 z-10 text-white">
            <div className="text-[10px] uppercase tracking-[0.4em] text-gray-400 font-bold mb-3">Giáp Chiến Thuật</div>
            <div className="w-80 h-6 bg-white/5 border border-white/10 p-1 relative">
              <div 
                className="h-full bg-gradient-to-r transition-all duration-300" 
                style={{ 
                  width: `${health}%`,
                  backgroundImage: playerTeam === 'BLUE' 
                    ? 'linear-gradient(to right, #166534, #22c55e)' 
                    : 'linear-gradient(to right, #854d0e, #eab308)'
                }} 
              />
              <div className="absolute inset-0 flex items-center justify-center text-[10px] font-black uppercase tracking-[0.2em]">
                {health}%
              </div>
            </div>
            
            {tankActive && (
              <div className="mt-4">
                <div className="text-[10px] uppercase tracking-[0.4em] text-gray-400 font-bold mb-3">Giáp Xe Tăng</div>
                <div className="w-80 h-4 bg-white/5 border border-white/10 p-1 relative">
                  <div 
                    className="h-full bg-green-500 transition-all duration-300" 
                    style={{ width: `${(tankHealth / 500) * 100}%` }} 
                  />
                  <div className="absolute inset-0 flex items-center justify-center text-[8px] font-black uppercase tracking-[0.2em]">
                    {Math.ceil((tankHealth / 500) * 100)}%
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Crosshair */}
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10 pointer-events-none">
            <div className="relative w-12 h-12">
              <div className={`absolute top-0 left-1/2 -translate-x-1/2 w-0.5 h-3 ${playerTeam === 'BLUE' ? 'bg-green-400/50' : 'bg-yellow-400/50'}`} />
              <div className={`absolute bottom-0 left-1/2 -translate-x-1/2 w-0.5 h-3 ${playerTeam === 'BLUE' ? 'bg-green-400/50' : 'bg-yellow-400/50'}`} />
              <div className={`absolute left-0 top-1/2 -translate-y-1/2 w-3 h-0.5 ${playerTeam === 'BLUE' ? 'bg-green-400/50' : 'bg-yellow-400/50'}`} />
              <div className={`absolute right-0 top-1/2 -translate-y-1/2 w-3 h-0.5 ${playerTeam === 'BLUE' ? 'bg-green-400/50' : 'bg-yellow-400/50'}`} />
              <div className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-1.5 h-1.5 ${playerTeam === 'BLUE' ? 'bg-green-400' : 'bg-yellow-400'} rounded-full shadow-[0_0_10px_rgba(34,197,94,0.8)]`} />
            </div>
          </div>

          {tankActive && !gateRammed && isDrivingTank && (
            <div className="absolute bottom-1/4 left-1/2 -translate-x-1/2 z-10 text-center">
              <div className="text-2xl font-black text-white bg-black/50 px-6 py-3 rounded-full uppercase tracking-widest border border-white/20">
                SỬ DỤNG <span className="text-yellow-400">[WASD]</span> ĐỂ LÁI XE TĂNG HÚC CỔNG!
              </div>
            </div>
          )}
        </>
      )}



          {!isDrivingTank && !isCutsceneActive && gameStarted && <HtmlOverlay ammo={weaponState.ammo} fireMode={weaponState.fireMode} isReloading={weaponState.isReloading} grenades={weaponState.grenades} />}
          
          {!isCutsceneActive && gameStarted && <MobileControls />}

          <Canvas 
            camera={{ fov: 75 }}
            gl={{ 
              antialias: false, 
              powerPreference: 'high-performance',
              stencil: false,
              depth: true,
              alpha: false
            }}
            dpr={1} // Lock to 1 for performance
            style={{ touchAction: 'none' }}
          >
            <color attach="background" args={["#87ceeb"]} />
            <ambientLight intensity={1.0} />
            <React.Suspense fallback={null}>
              <GameScene 
                gameStarted={gameStarted}
                victory={victory}
                isCutsceneActive={isCutsceneActive}
                gateRammed={gateRammed}
                tankActive={tankActive}
                isDrivingTank={isDrivingTank}
                handleHitGate={handleHitGate}
                handleShoot={handleShoot}
                handleThrowGrenade={handleThrowGrenade}
                playerPos={playerPos}
                playerTeam={playerTeam}
                setWeaponState={setWeaponState}
                bullets={bullets}
                grenades={grenades}
                handleExplode={handleExplode}
                explosions={explosions}
                debris={debris}
                sparks={sparks}
                muzzleFlashes={muzzleFlashes}
                smokeClouds={smokeClouds}
                medkits={medkits}
                handlePickupMedkit={handlePickupMedkit}
                bots={bots}
                botPositions={botPositions}
                tankPos={tankPos}
                sceneRef={sceneRef}
              />
            </React.Suspense>
            {gameStarted && !isCutsceneActive && (window.innerWidth >= 1024 ? <PointerLockControls /> : <TouchControls />)}
          </Canvas>
        </>
      )}
    </div>
  );
}
