import { responseScores } from './response-metrics.js';
import { optimizeDefense } from './defensive-position-optimizer.js';

function solve(scene, fitted, individual) {
  const direction = String(scene.metric).toLowerCase() === 'integrity' ? 'maximum' : 'minimum';
  const result = optimizeDefense(scene, fitted, { direction, individual });
  return individual ? result : result[direction];
}

self.onmessage = ({ data: { scene, scenes, fitted, individual, response } }) => {
  try {
    if (response) {
      const { frames, meta, clip } = response;
      const metrics = responseScores(frames, meta, fitted, clip, (second, values) =>
        self.postMessage({ second, values }));
      self.postMessage({ metrics });
      return;
    }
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
