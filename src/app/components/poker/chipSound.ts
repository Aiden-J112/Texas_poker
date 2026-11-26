import collisionSound from './chip-collision.wav';

let audio: { context: AudioContext; buffer: Promise<AudioBuffer | null> } | null = null;

export function prepareChipSound() {
  try {
    const context = new AudioContext();
    audio = {
      context,
      buffer: fetch(collisionSound)
        .then(response => response.arrayBuffer())
        .then(bytes => context.decodeAudioData(bytes))
        .catch(() => null)
    };
    const unlock = () => {
      if (context.state !== 'running') void context.resume().catch(() => {});
    };
    window.addEventListener('pointerup', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerup', unlock);
      window.removeEventListener('keydown', unlock);
      audio = null;
      void context.close().catch(() => {});
    };
  } catch {
    // The game also runs in browsers and WebViews where audio is unavailable.
    return undefined;
  }
}

export function playChipSound(isCurrent: () => boolean) {
  const sound = audio;
  if (!sound || sound.context.state !== 'running') return;
  const arrival = performance.now() + 280;
  window.setTimeout(() => {
    if (!isCurrent()) return;
    void sound.buffer.then(buffer => {
      const { context } = sound;
      if (!buffer || !isCurrent() || context.state !== 'running' || performance.now() > arrival + 500) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.start();
    }).catch(() => {});
  }, 280);
}
