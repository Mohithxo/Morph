import { config } from "../config.js";

/** Stream natural TTS audio from ElevenLabs. Returns the fetch Response. */
export async function ttsFetch(text) {
  if (!config.ELEVENLABS_API_KEY) {
    const err = new Error("ELEVENLABS_API_KEY not configured");
    err.noKey = true;
    throw err;
  }
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${config.ELEVENLABS_VOICE_ID}/stream?output_format=mp3_44100_128`;
  const r = await fetch(url, {
    method: "POST",
    headers: {
      "xi-api-key": config.ELEVENLABS_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      text: String(text || "").slice(0, 2500),
      model_id: "eleven_turbo_v2_5",
      voice_settings: { stability: 0.5, similarity_boost: 0.75 },
    }),
  });
  if (!r.ok) {
    throw new Error(`ElevenLabs error ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
  return r;
}
