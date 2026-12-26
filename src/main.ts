import './styles/main.css';
import { GameEngine } from './game/GameEngine.ts';

const canvas = document.getElementById('scene-canvas') as HTMLCanvasElement | null;
const hudRoot = document.getElementById('hud-root');
const galaxyMapRoot = document.getElementById('galaxy-map-root');

if (!canvas || !hudRoot || !galaxyMapRoot) {
  throw new Error('Missing required DOM containers (#scene-canvas, #hud-root, #galaxy-map-root)');
}

const engine = new GameEngine(canvas, hudRoot, galaxyMapRoot);
engine.start();

window.addEventListener('beforeunload', () => {
  engine.dispose();
});
