// Independent local text-to-WAV worker. GPL. Uses the original CommonJS sources.
const module = { exports: {} };
importScripts('ESpeak.js');
const engine = module.exports;
function require(name) {
  if (name === './ESpeak.js') return engine;
  throw new Error('Unknown dependency');
}
importScripts('mespeak.js');
const reader = module.exports;
const ready = Promise.all(
  ['voice-config.json', 'voice-en.json'].map((path) => fetch(path).then((r) => r.json())),
).then(([config, voice]) => {
  reader.loadConfig(config);
  reader.loadVoice(voice);
});
self.onmessage = async ({ data: { id, text } }) => {
  try {
    await ready;
    const wav = reader.speak(text.slice(0, 360).replace(/[<>]/g, ' '), { rawdata: true, speed: 163 });
    if (!wav || wav.byteLength < 80) throw Error('Empty WAV');
    self.postMessage({ id, wav }, [wav]);
  } catch {
    self.postMessage({ id, error: true });
  }
};
