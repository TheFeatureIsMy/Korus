import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { synthesizeCloudSpeech } from "@t3tools/client-runtime/voice-input";
import { OpenAiTtsVoice, type VoiceTtsEngine } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import { containsCjkText } from "./voiceCall.logic";

const isOpenAiTtsVoice = Schema.is(OpenAiTtsVoice);

export interface VoiceTtsSpeakOptions {
  readonly engine: VoiceTtsEngine;
  readonly voice: string;
  readonly rate: number;
  readonly prepared: PreparedConnection | null;
  readonly preferredLanguage?: string | undefined;
  readonly onStateChange?: (speaking: boolean) => void;
  readonly onFallbackToSystem?: (error: unknown) => void;
}

export interface VoiceTtsPlayer {
  speak: (text: string, options: VoiceTtsSpeakOptions) => Promise<boolean>;
  stop: () => void;
  isSpeaking: () => boolean;
}

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function pickSystemVoice(
  voices: SpeechSynthesisVoice[],
  configuredVoice: string,
  text: string,
  preferredLanguage?: string,
): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  const trimmedVoice = configuredVoice.trim().toLowerCase();
  if (trimmedVoice) {
    const exact = voices.find((v) => v.name.toLowerCase() === trimmedVoice);
    if (exact) return exact;
    const partial = voices.find((v) => v.name.toLowerCase().includes(trimmedVoice));
    if (partial) return partial;
  }
  const targetLangPrefix = containsCjkText(text)
    ? "zh"
    : preferredLanguage && preferredLanguage !== "auto"
      ? preferredLanguage.toLowerCase().split(/[-_]/)[0]
      : "en";
  return (
    voices.find((v) => v.localService && v.lang.toLowerCase().startsWith(targetLangPrefix ?? "")) ??
    voices.find((v) => v.lang.toLowerCase().startsWith(targetLangPrefix ?? "")) ??
    voices.find((v) => v.default) ??
    voices[0] ??
    null
  );
}

export function createVoiceTtsPlayer(): VoiceTtsPlayer {
  let generation = 0;
  let speaking = false;
  let activeAudio: HTMLAudioElement | null = null;
  let activeObjectUrl: string | null = null;
  let activeStateCallback: ((speaking: boolean) => void) | undefined;

  const setSpeaking = (next: boolean, onStateChange?: (speaking: boolean) => void) => {
    speaking = next;
    const cb = onStateChange ?? activeStateCallback;
    if (cb) cb(next);
  };

  const cleanupCurrentMedia = () => {
    if (activeAudio) {
      activeAudio.onended = null;
      activeAudio.onerror = null;
      activeAudio.pause();
      activeAudio = null;
    }
    if (activeObjectUrl) {
      URL.revokeObjectURL(activeObjectUrl);
      activeObjectUrl = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore unavailable speechSynthesis teardown errors.
      }
    }
  };

  const stop = () => {
    generation += 1;
    cleanupCurrentMedia();
    if (speaking) {
      setSpeaking(false);
    }
    activeStateCallback = undefined;
  };

  const speakWithSystem = (
    text: string,
    token: number,
    options: VoiceTtsSpeakOptions,
  ): Promise<boolean> => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      try {
        const synth = window.speechSynthesis;
        const utterance = new SpeechSynthesisUtterance(text);
        const voices = synth.getVoices();
        const chosen = pickSystemVoice(voices, options.voice, text, options.preferredLanguage);
        if (chosen) utterance.voice = chosen;
        utterance.rate = Math.max(0.5, Math.min(2.0, options.rate));
        if (containsCjkText(text)) {
          utterance.lang = chosen?.lang || "zh-CN";
        }
        let settled = false;
        const settle = (completed: boolean) => {
          if (settled) return;
          settled = true;
          if (token === generation) {
            setSpeaking(false, options.onStateChange);
          }
          resolve(completed && token === generation);
        };
        utterance.onend = () => settle(true);
        utterance.onerror = () => settle(false);
        synth.cancel();
        synth.speak(utterance);
      } catch {
        if (token === generation) {
          setSpeaking(false, options.onStateChange);
        }
        resolve(false);
      }
    });
  };

  const speakWithOpenAi = async (
    text: string,
    token: number,
    options: VoiceTtsSpeakOptions,
  ): Promise<boolean> => {
    if (!options.prepared) {
      throw new Error("Environment connection unavailable for cloud speech.");
    }
    const voice = isOpenAiTtsVoice(options.voice) ? options.voice : undefined;
    const { audioBase64, mimeType } = await runEnvironmentSpeech(
      synthesizeCloudSpeech(options.prepared, {
        text,
        ...(voice ? { voice } : {}),
        speed: Math.max(0.5, Math.min(2.0, options.rate)),
      }),
    );
    if (token !== generation) return false;
    const bytes = decodeBase64ToBytes(audioBase64);
    const blob = new Blob([bytes], { type: mimeType || "audio/mpeg" });
    const objectUrl = URL.createObjectURL(blob);
    activeObjectUrl = objectUrl;
    const audio = new Audio(objectUrl);
    activeAudio = audio;
    return await new Promise<boolean>((resolve, reject) => {
      audio.onended = () => {
        if (activeObjectUrl === objectUrl) {
          URL.revokeObjectURL(objectUrl);
          activeObjectUrl = null;
        }
        if (activeAudio === audio) activeAudio = null;
        if (token === generation) {
          setSpeaking(false, options.onStateChange);
        }
        resolve(token === generation);
      };
      audio.onerror = () => {
        if (activeObjectUrl === objectUrl) {
          URL.revokeObjectURL(objectUrl);
          activeObjectUrl = null;
        }
        if (activeAudio === audio) activeAudio = null;
        reject(new Error("Audio playback failed."));
      };
      void audio.play().catch((playError) => {
        reject(playError);
      });
    });
  };

  const speak = async (text: string, options: VoiceTtsSpeakOptions): Promise<boolean> => {
    const trimmed = text.trim();
    if (!trimmed) return false;
    generation += 1;
    const token = generation;
    cleanupCurrentMedia();
    activeStateCallback = options.onStateChange;
    setSpeaking(true, options.onStateChange);

    if (options.engine === "openai") {
      try {
        return await speakWithOpenAi(trimmed, token, options);
      } catch (error) {
        if (token !== generation) return false;
        options.onFallbackToSystem?.(error);
        return await speakWithSystem(trimmed, token, options);
      }
    }
    return await speakWithSystem(trimmed, token, options);
  };

  return {
    speak,
    stop,
    isSpeaking: () => speaking,
  };
}
