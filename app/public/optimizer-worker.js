import { optimizeDefense } from './defensive-position-optimizer.js';

function solve(scene, fitted, individual) {
  const direction = scene.metric === 'integrity' ? 'maximum' : 'minimum';
  const result = optimizeDefense(scene, fitted, { direction, individual });
  return individual ? result : result[direction];
}

self.onmessage = ({ data: { scene, scenes, fitted, individual } }) => {
  try {
    if (!scenes) {
      self.postMessage({ result: solve(scene, fitted) });
      return;
    }
    const results = scenes.map((sample, index) => {
      try {
        return sample ? solve(sample, fitted, individual) : null;
      } catch {
        return null;
      } finally {
        self.postMessage({ completed: index + 1 });
      }
    });
    self.postMessage({ results });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
