import chip1 from './chip-sounds/chip-1.wav';
import chip2 from './chip-sounds/chip-2.wav';
import chip3 from './chip-sounds/chip-3.wav';
import chip4 from './chip-sounds/chip-4.wav';
import chip5 from './chip-sounds/chip-5.wav';
import { chipSoundTierIndex } from './chipSoundTier';

/** 五个档位的音源，索引 0 = 1 击，4 = 5 击。 */
const CHIP_SOUND_URLS = [chip1, chip2, chip3, chip4, chip5];

interface ChipSound {
  context: AudioContext;
  /** 五个档位的解码结果；某一档解码失败时为 null，播放时跳过。 */
  buffers: Array<Promise<AudioBuffer | null>>;
  unlocking: Promise<void> | null;
}

let audio: ChipSound | null = null;

export function prepareChipSound() {
  try {
    const context = new AudioContext();
    const sound: ChipSound = {
      context,
      unlocking: null,
      buffers: CHIP_SOUND_URLS.map(url =>
        fetch(url)
          .then(response => response.arrayBuffer())
          .then(bytes => context.decodeAudioData(bytes))
          .catch(() => null)
      )
    };
    audio = sound;
    const unlock = () => {
      if (context.state === 'running' || sound.unlocking) return;
      sound.unlocking = context.resume().catch(() => {}).finally(() => { sound.unlocking = null; });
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

/**
 * 播放一次筹码碰撞音。
 * @param contribution 本次投入的筹码增量，用于选档（1 击 … 5 击）
 * @param bigBlind 当前大盲，参与一级选档
 * @param isCurrent 播放入口是否仍然有效（手数或连接已推进时会被丢弃）
 */
export function playChipSound(contribution: number, bigBlind: number, isCurrent: () => boolean) {
  const sound = audio;
  if (!sound || (sound.context.state !== 'running' && !sound.unlocking)) return;
  const tier = chipSoundTierIndex(contribution, bigBlind);
  const ready = Promise.all([sound.buffers[tier], sound.unlocking]);
  const arrival = performance.now() + 280;
  window.setTimeout(() => {
    if (!isCurrent()) return;
    void ready.then(([buffer]) => {
      const { context } = sound;
      if (!buffer || !isCurrent() || context.state !== 'running' || performance.now() > arrival + 500) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.start();
    }).catch(() => {});
  }, 280);
}
