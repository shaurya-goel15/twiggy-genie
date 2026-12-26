import { useCallback, useEffect, useRef, useState } from "react";

interface SpeechRecResult {
  transcript: string;
}

interface SpeechRecEvent {
  results: ArrayLike<ArrayLike<SpeechRecResult> & { isFinal: boolean }>;
}

interface SpeechRecInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: SpeechRecEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecCtor = new () => SpeechRecInstance;

function getSpeechCtor(): SpeechRecCtor | null {
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecCtor;
    webkitSpeechRecognition?: SpeechRecCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function useVoice() {
  const [supported] = useState(() => Boolean(getSpeechCtor()));
  const [listening, setListening] = useState(false);
  const [lang, setLang] = useState<"en-IN" | "hi-IN">("en-IN");
  const [speakEnabled, setSpeakEnabled] = useState(false);
  const [autoSend, setAutoSend] = useState(false);
  const recRef = useRef<SpeechRecInstance | null>(null);

  const toggleListen = useCallback(
    (onTranscript: (text: string, isFinal: boolean) => void) => {
      if (listening && recRef.current) {
        recRef.current.stop();
        setListening(false);
        return;
      }
      const Ctor = getSpeechCtor();
      if (!Ctor) return;
      const rec = new Ctor();
      rec.lang = lang;
      rec.interimResults = true;
      rec.continuous = false;
      rec.onresult = (e) => {
        const parts: string[] = [];
        let isFinal = false;
        for (let i = 0; i < e.results.length; i++) {
          const piece = e.results[i][0].transcript.trim();
          if (piece) parts.push(piece);
          if (e.results[i].isFinal) isFinal = true;
        }
        onTranscript(parts.join(" "), isFinal);
      };
      rec.onerror = () => setListening(false);
      rec.onend = () => setListening(false);
      recRef.current = rec;
      setListening(true);
      try {
        rec.start();
      } catch {
        setListening(false);
      }
    },
    [lang, listening]
  );

  const speak = useCallback(
    (text: string) => {
      if (!speakEnabled || !("speechSynthesis" in window) || !text.trim()) return;
      const synth = window.speechSynthesis;
      synth.cancel();

      const clean = text
        .replace(/[*_`#]/g, "")
        .replace(/₹\s*/g, "rupees ")
        .replace(/\bRs\.?\s*/gi, "rupees ")
        .replace(/\s*\n+\s*/g, ". ")
        .replace(/\s{2,}/g, " ")
        .trim()
        .slice(0, 600);
      if (!clean) return;

      const voices = synth.getVoices();
      const langPrefix = lang.split("-")[0];
      const preferred =
        voices.find((v) => v.lang === lang && /natural|google|microsoft/i.test(v.name)) ||
        voices.find((v) => v.lang === lang) ||
        voices.find((v) => v.lang.startsWith(langPrefix));

      // Split into sentence chunks so Chrome Web Speech doesn't stutter on long utterances.
      const chunks = clean.match(/[^.!?]+[.!?]*/g) || [clean];
      for (const rawChunk of chunks) {
        const chunk = rawChunk.trim();
        if (!chunk) continue;
        const utter = new SpeechSynthesisUtterance(chunk);
        utter.lang = lang;
        utter.rate = 1.0;
        if (preferred) utter.voice = preferred;
        synth.speak(utter);
      }
    },
    [lang, speakEnabled]
  );

  useEffect(() => {
    if (!speakEnabled && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }, [speakEnabled]);

  useEffect(() => {
    return () => {
      recRef.current?.stop();
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  return {
    supported,
    listening,
    lang,
    setLang,
    speakEnabled,
    setSpeakEnabled,
    autoSend,
    setAutoSend,
    toggleListen,
    speak,
  };
}
