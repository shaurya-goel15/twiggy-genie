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
      window.speechSynthesis.cancel();
      const clean = text.replace(/[*_`#]/g, "").slice(0, 500);
      const utter = new SpeechSynthesisUtterance(clean);
      utter.lang = lang;
      window.speechSynthesis.speak(utter);
    },
    [lang, speakEnabled]
  );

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
