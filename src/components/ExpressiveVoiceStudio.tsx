"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Languages,
  Mic,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Volume2,
  X,
} from "lucide-react";

interface LanguageOption {
  code: string;
  label: string;
  speechLang: string;
  fallbackPrefixes: string[];
  sampleScript: string;
}

interface EmotionPreset {
  id: string;
  label: string;
  badge: string;
  rate: number;
  pitch: number;
  volume: number;
  pauseMs: number;
  description: string;
  gestureCue: string;
  accentHex: string;
  waveSpeedMs: number;
  waveScale: number;
}

const LANGUAGE_OPTIONS: LanguageOption[] = [
  {
    code: "en-IN",
    label: "English (India)",
    speechLang: "en-IN",
    fallbackPrefixes: ["en-in", "en-gb", "en-us", "en"],
    sampleScript:
      "Welcome to our story! Sometimes, a single bold idea changes everything. Take a deep breath... trust the journey, and let your work speak louder than words.",
  },
  {
    code: "hi-IN",
    label: "हिन्दी (Hindi)",
    speechLang: "hi-IN",
    fallbackPrefixes: ["hi-in", "hi", "en-in"],
    sampleScript:
      "नमस्कार दोस्तों! हर बड़े सपने की शुरुआत एक छोटे कदम से होती है। दिल से मेहनत कीजिए... सफलता आपका रास्ता खुद ढूंढ लेगी।",
  },
  {
    code: "hinglish",
    label: "Hinglish (Mix)",
    speechLang: "en-IN",
    fallbackPrefixes: ["en-in", "hi-in", "en-gb", "en"],
    sampleScript:
      "Namaste dosto! Zindagi mein badi jeet chahiye toh bas itna yaad rakho... focus, honesty, aur apni team par bharosa. Chaliye, shuru karte hain!",
  },
  {
    code: "en-US",
    label: "English (US)",
    speechLang: "en-US",
    fallbackPrefixes: ["en-us", "en-gb", "en"],
    sampleScript:
      "Every great business begins with clarity and courage. Ready to bring your script to life? Choose a mood, press play, and hear the difference!",
  },
  {
    code: "en-GB",
    label: "English (UK)",
    speechLang: "en-GB",
    fallbackPrefixes: ["en-gb", "en-in", "en"],
    sampleScript:
      "Good evening, everyone. Precision matters, yet emotion is what people remember. Craft your message thoughtfully, and let every pause land.",
  },
  {
    code: "pa-IN",
    label: "ਪੰਜਾਬੀ (Punjabi)",
    speechLang: "pa-IN",
    fallbackPrefixes: ["pa-in", "pa", "hi-in", "en-in"],
    sampleScript:
      "ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਦੋਸਤੋ! ਹਿੰਮਤ ਅਤੇ ਮਿਹਨਤ ਨਾਲ ਹਰ ਮੰਜ਼ਿਲ ਆਸਾਨ ਹੋ ਜਾਂਦੀ ਹੈ। ਆਪਣਾ ਸੁਪਨਾ ਵੱਡਾ ਰੱਖੋ!",
  },
  {
    code: "mr-IN",
    label: "मराठी (Marathi)",
    speechLang: "mr-IN",
    fallbackPrefixes: ["mr-in", "mr", "hi-in", "en-in"],
    sampleScript:
      "नमस्कार मित्रांनो! आत्मविश्वास आणि सातत्याने केलेले काम नेहमीच यश मिळवून देते. चला, आज काहीतरी खास करूया!",
  },
  {
    code: "gu-IN",
    label: "ગુજરાતી (Gujarati)",
    speechLang: "gu-IN",
    fallbackPrefixes: ["gu-in", "gu", "hi-in", "en-in"],
    sampleScript:
      "નમસ્તે મિત્રો! દરેક નવી શરૂઆતમાં એક અનોખી શક્તિ હોય છે. વિશ્વાસ રાખો અને આગળ વધો!",
  },
  {
    code: "bn-IN",
    label: "বাংলা (Bengali)",
    speechLang: "bn-IN",
    fallbackPrefixes: ["bn-in", "bn", "hi-in", "en-in"],
    sampleScript:
      "নমস্কার বন্ধুরা! প্রতিটি সুন্দর গল্পের শুরু হয় একটা সাহসী স্বপ্ন দিয়ে। মন দিয়ে কাজ করুন, সাফল্য আসবেই!",
  },
  {
    code: "ta-IN",
    label: "தமிழ் (Tamil)",
    speechLang: "ta-IN",
    fallbackPrefixes: ["ta-in", "ta", "en-in"],
    sampleScript:
      "வணக்கம் நண்பர்களே! நம்பிக்கையும் விடாமுயற்சியும் இருந்தால் எந்த இலக்கையும் அடைய முடியும்!",
  },
  {
    code: "te-IN",
    label: "తెలుగు (Telugu)",
    speechLang: "te-IN",
    fallbackPrefixes: ["te-in", "te", "en-in"],
    sampleScript:
      "నమస్కారం మిత్రులారా! స్పష్టమైన ఆలోచన, కష్టపడే తత్వం ఉంటే ప్రతి కల నిజమవుతుంది!",
  },
  {
    code: "ur-PK",
    label: "اردو (Urdu)",
    speechLang: "ur-PK",
    fallbackPrefixes: ["ur-pk", "ur-in", "ur", "hi-in"],
    sampleScript:
      "السلام علیکم دوستو! ہر کامیابی کے پیچھے صبر، محنت اور یقین کی ایک کہانی ہوتی ہے۔",
  },
];

const TOP_4_LANG_CODES = ["en-IN", "hi-IN", "hinglish", "pa-IN"];

const EMOTION_PRESETS: EmotionPreset[] = [
  {
    id: "dramatic",
    label: "Dramatic Narrator",
    badge: "🎬",
    rate: 0.86,
    pitch: 0.84,
    volume: 1.0,
    pauseMs: 650,
    description: "Deep, theatrical delivery with cinematic pauses",
    gestureCue: "Wide slow sweep • Hold beat on pauses",
    accentHex: "#c084fc",
    waveSpeedMs: 1150,
    waveScale: 1.15,
  },
  {
    id: "warm",
    label: "Warm & Heartfelt",
    badge: "💛",
    rate: 0.9,
    pitch: 0.96,
    volume: 0.95,
    pauseMs: 460,
    description: "Gentle, empathetic tone for heartfelt messages",
    gestureCue: "Open gentle wave • Soft nodding cadence",
    accentHex: "#fbbf24",
    waveSpeedMs: 1050,
    waveScale: 0.9,
  },
  {
    id: "energetic",
    label: "Energetic & Bold",
    badge: "⚡",
    rate: 1.14,
    pitch: 1.08,
    volume: 1.0,
    pauseMs: 240,
    description: "Fast, punchy rhythm for launches & promos",
    gestureCue: "Rapid upward pulse • Crisp emphasis",
    accentHex: "#34d399",
    waveSpeedMs: 520,
    waveScale: 1.35,
  },
  {
    id: "cheerful",
    label: "Cheerful & Joyful",
    badge: "😊",
    rate: 1.06,
    pitch: 1.16,
    volume: 1.0,
    pauseMs: 280,
    description: "Bright, upbeat tone for greetings & celebrations",
    gestureCue: "Bouncy lift • Smiling rising inflection",
    accentHex: "#fb7185",
    waveSpeedMs: 660,
    waveScale: 1.15,
  },
  {
    id: "calm",
    label: "Calm Storyteller",
    badge: "🌿",
    rate: 0.92,
    pitch: 0.98,
    volume: 0.9,
    pauseMs: 520,
    description: "Balanced, soothing pacing for long scripts",
    gestureCue: "Even breathing arc • Relaxed flow",
    accentHex: "#38bdf8",
    waveSpeedMs: 1300,
    waveScale: 0.8,
  },
  {
    id: "serious",
    label: "Serious & Newsroom",
    badge: "🎙️",
    rate: 1.0,
    pitch: 0.92,
    volume: 1.0,
    pauseMs: 380,
    description: "Crisp, steady voice for formal announcements",
    gestureCue: "Measured upright stance • Exact timing",
    accentHex: "#94a3b8",
    waveSpeedMs: 780,
    waveScale: 0.95,
  },
  {
    id: "suspense",
    label: "Suspense / Soft",
    badge: "🌙",
    rate: 0.8,
    pitch: 0.8,
    volume: 0.78,
    pauseMs: 720,
    description: "Slow, hushed tension with long dramatic beats",
    gestureCue: "Low hushed pulse • Lingering stillness",
    accentHex: "#818cf8",
    waveSpeedMs: 1550,
    waveScale: 0.65,
  },
];

function splitIntoExpressiveSegments(raw: string): string[] {
  const cleaned = raw.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return [];
  const pieces = cleaned
    .split(/(?<=[.!?।|]|\.\.\.)\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return pieces.length > 0 ? pieces : [cleaned];
}

function pickBestVoice(
  voices: SpeechSynthesisVoice[],
  langOpt: LanguageOption,
  manualVoiceUri: string
): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  if (manualVoiceUri) {
    const manual = voices.find((v) => v.voiceURI === manualVoiceUri);
    if (manual) return manual;
  }
  for (const prefix of langOpt.fallbackPrefixes) {
    const hit = voices.find((v) => v.lang.toLowerCase().startsWith(prefix));
    if (hit) return hit;
  }
  return voices.find((v) => v.default) || voices[0] || null;
}

export function ExpressiveVoiceStudioButton({
  variant = "hero",
}: {
  variant?: "hero" | "floating";
}) {
  const [open, setOpen] = useState(false);
  const [langCode, setLangCode] = useState<string>("en-IN");
  const [emotionId, setEmotionId] = useState<string>("dramatic");
  const [scriptText, setScriptText] = useState<string>(LANGUAGE_OPTIONS[0].sampleScript);
  const [rate, setRate] = useState<number>(EMOTION_PRESETS[0].rate);
  const [pitch, setPitch] = useState<number>(EMOTION_PRESETS[0].pitch);
  const [volume, setVolume] = useState<number>(EMOTION_PRESETS[0].volume);
  const [pauseMs, setPauseMs] = useState<number>(EMOTION_PRESETS[0].pauseMs);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [manualVoiceUri, setManualVoiceUri] = useState<string>("");
  const [supported, setSupported] = useState<boolean>(true);
  const [speakingState, setSpeakingState] = useState<"IDLE" | "SPEAKING" | "PAUSED">("IDLE");
  const [activeSegIdx, setActiveSegIdx] = useState<number>(-1);
  const [statusMsg, setStatusMsg] = useState<string>("");

  const playRunIdRef = useRef<number>(0);
  const pauseTimerRef = useRef<number | null>(null);

  const selectedLang = useMemo(
    () => LANGUAGE_OPTIONS.find((l) => l.code === langCode) || LANGUAGE_OPTIONS[0],
    [langCode]
  );
  const selectedEmotion = useMemo(
    () => EMOTION_PRESETS.find((e) => e.id === emotionId) || EMOTION_PRESETS[0],
    [emotionId]
  );
  const segments = useMemo(() => splitIntoExpressiveSegments(scriptText), [scriptText]);

  const stopPlayback = useCallback(() => {
    playRunIdRef.current += 1;
    if (pauseTimerRef.current !== null) {
      window.clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingState("IDLE");
    setActiveSegIdx(-1);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      queueMicrotask(() => setSupported(false));
      return;
    }
    const loadVoices = () => {
      const list = window.speechSynthesis.getVoices();
      setVoices(list);
    };
    queueMicrotask(loadVoices);
    window.speechSynthesis.onvoiceschanged = loadVoices;
    return () => {
      window.speechSynthesis.onvoiceschanged = null;
      stopPlayback();
    };
  }, [stopPlayback]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        stopPlayback();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, stopPlayback]);

  const matchingVoices = useMemo(() => {
    const exactPref = selectedLang.speechLang.toLowerCase().slice(0, 2);
    const matching = voices.filter((v) => v.lang.toLowerCase().startsWith(exactPref));
    const others = voices.filter((v) => !v.lang.toLowerCase().startsWith(exactPref));
    return [...matching, ...others];
  }, [voices, selectedLang]);

  const activeVoice = useMemo(
    () => pickBestVoice(voices, selectedLang, manualVoiceUri),
    [voices, selectedLang, manualVoiceUri]
  );

  const handleSelectEmotion = (preset: EmotionPreset) => {
    setEmotionId(preset.id);
    setRate(preset.rate);
    setPitch(preset.pitch);
    setVolume(preset.volume);
    setPauseMs(preset.pauseMs);
    setStatusMsg(`Emotion set to ${preset.label}.`);
  };

  const handleChangeLanguage = (nextCode: string) => {
    stopPlayback();
    const prevSample = selectedLang.sampleScript;
    const nextLang = LANGUAGE_OPTIONS.find((l) => l.code === nextCode) || LANGUAGE_OPTIONS[0];
    setLangCode(nextLang.code);
    setManualVoiceUri("");
    // Swap sample script only if user hasn't customized their own text
    if (!scriptText.trim() || scriptText.trim() === prevSample.trim()) {
      setScriptText(nextLang.sampleScript);
    }
    const exactPrefix = nextLang.speechLang.toLowerCase().slice(0, 2);
    const hasNative = voices.some((v) => v.lang.toLowerCase().startsWith(exactPrefix));
    setStatusMsg(
      hasNative
        ? `Language set to ${nextLang.label}.`
        : `${nextLang.label} selected (using closest browser voice; install the OS language pack for native accent).`
    );
  };

  const handlePlay = () => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setSupported(false);
      return;
    }
    if (speakingState === "PAUSED") {
      window.speechSynthesis.resume();
      setSpeakingState("SPEAKING");
      setStatusMsg("Resumed playback.");
      return;
    }
    if (segments.length === 0) {
      setStatusMsg("Please enter a script first.");
      return;
    }
    stopPlayback();
    const runId = playRunIdRef.current;
    setSpeakingState("SPEAKING");
    setStatusMsg(`Speaking in ${selectedLang.label} • ${selectedEmotion.label}`);

    const speakNext = (idx: number) => {
      if (playRunIdRef.current !== runId) return;
      if (idx >= segments.length) {
        setSpeakingState("IDLE");
        setActiveSegIdx(-1);
        setStatusMsg("Finished speaking.");
        return;
      }
      const seg = segments[idx];
      setActiveSegIdx(idx);
      const utter = new SpeechSynthesisUtterance(seg);
      utter.lang = activeVoice?.lang || selectedLang.speechLang;
      if (activeVoice) utter.voice = activeVoice;

      // Subtle dynamic punctuation inflection for natural expressive delivery
      const isExclaim = seg.endsWith("!");
      const isQuestion = seg.endsWith("?");
      const hasEllipsis = seg.includes("...");
      const segRate = Math.min(2, Math.max(0.5, rate + (isExclaim ? 0.06 : hasEllipsis ? -0.05 : 0)));
      const segPitch = Math.min(2, Math.max(0.5, pitch + (isExclaim ? 0.08 : isQuestion ? 0.1 : 0)));

      utter.rate = segRate;
      utter.pitch = segPitch;
      utter.volume = Math.min(1, Math.max(0.1, volume));

      utter.onend = () => {
        if (playRunIdRef.current !== runId) return;
        const extraPause = hasEllipsis ? 260 : isExclaim ? 120 : 0;
        const gap = Math.max(0, pauseMs + extraPause);
        if (idx + 1 < segments.length && gap > 0) {
          pauseTimerRef.current = window.setTimeout(() => speakNext(idx + 1), gap);
        } else {
          speakNext(idx + 1);
        }
      };
      utter.onerror = () => {
        if (playRunIdRef.current !== runId) return;
        setSpeakingState("IDLE");
        setActiveSegIdx(-1);
        setStatusMsg("Browser could not synthesize this segment. Try selecting another voice.");
      };
      window.speechSynthesis.speak(utter);
    };

    speakNext(0);
  };

  const handlePause = () => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    if (speakingState === "SPEAKING") {
      window.speechSynthesis.pause();
      setSpeakingState("PAUSED");
      setStatusMsg("Paused.");
    }
  };

  const triggerButton =
    variant === "floating" ? (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open Expressive Voice Studio"
        title="Expressive Voice Studio (Original Multi-Language Script-to-Voice)"
        className="fixed bottom-3 left-3 z-30 inline-flex items-center gap-2 rounded-full border border-fuchsia-400/50 bg-gradient-to-r from-indigo-600 to-fuchsia-600 px-3.5 py-2 text-xs font-bold text-white shadow-lg shadow-fuchsia-950/50 hover:from-indigo-500 hover:to-fuchsia-500 transition cursor-pointer"
      >
        <Mic className="h-4 w-4" />
        <span className="hidden sm:inline">Voice Studio</span>
      </button>
    ) : (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-2 rounded-lg border border-fuchsia-400/50 bg-gradient-to-r from-fuchsia-500/25 to-indigo-500/25 px-4 py-2.5 text-sm font-semibold text-fuchsia-100 hover:from-fuchsia-500/35 hover:to-indigo-500/35 transition cursor-pointer"
        title="Turn any script into expressive original speech with emotion & language controls"
      >
        <Mic className="h-4 w-4 text-fuchsia-300" /> Voice Studio (Emotions &amp; Languages)
      </button>
    );

  const activeSeg = activeSegIdx >= 0 ? segments[activeSegIdx] || "" : "";
  const activeBurstBoost = activeSeg.endsWith("!")
    ? 1.25
    : activeSeg.endsWith("?")
      ? 1.1
      : activeSeg.includes("...")
        ? 0.7
        : 1.0;

  return (
    <>
      {triggerButton}

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Expressive Script-to-Voice Studio"
        >
          <style>{`
            @keyframes evsWaveBar {
              0%, 100% { transform: scaleY(0.28); opacity: 0.65; }
              50% { transform: scaleY(1); opacity: 1; }
            }
            @keyframes evsOrbBreath {
              0%, 100% { transform: scale(1) rotate(-3deg); }
              50% { transform: scale(1.08) rotate(3deg); }
            }
            @keyframes evsHaloPulse {
              0% { transform: scale(0.92); opacity: 0.55; }
              70% { transform: scale(1.22); opacity: 0; }
              100% { transform: scale(1.22); opacity: 0; }
            }
          `}</style>
          <div className="relative w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-2xl border border-indigo-500/40 bg-slate-900 shadow-2xl">
            <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/95 px-5 py-4 backdrop-blur">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-fuchsia-500 to-indigo-600 text-white shadow">
                  <Volume2 className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-white truncate">
                    Expressive Script-to-Voice Studio
                  </h2>
                  <p className="text-[11px] text-slate-400 truncate">
                    Original synthetic browser voices • Multi-language &amp; emotions • No celebrity impersonation
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  stopPlayback();
                  setOpen(false);
                }}
                aria-label="Close Voice Studio"
                className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-5 p-5">
              {!supported && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                  Your browser does not support Web Speech synthesis. Try Chrome, Edge, or Safari for instant voice playback.
                </div>
              )}

              {/* Top 4 popular languages quick-switch + full 12-language dropdown */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    Top 4 Languages:
                  </span>
                  {TOP_4_LANG_CODES.map((code) => {
                    const opt = LANGUAGE_OPTIONS.find((l) => l.code === code);
                    if (!opt) return null;
                    const active = langCode === code;
                    return (
                      <button
                        key={code}
                        type="button"
                        onClick={() => handleChangeLanguage(code)}
                        className={`rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                          active
                            ? "border-emerald-400 bg-emerald-500/20 text-emerald-200"
                            : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-400/60"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1.5 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                      <Languages className="h-3.5 w-3.5 text-indigo-300" /> All 12 Languages
                    </span>
                    <select
                      value={langCode}
                      onChange={(e) => handleChangeLanguage(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-400 focus:outline-none"
                    >
                      {LANGUAGE_OPTIONS.map((l) => (
                        <option key={l.code} value={l.code}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1.5 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                      <Sparkles className="h-3.5 w-3.5 text-fuchsia-300" /> Original Voice (Device Installed)
                    </span>
                    <select
                      value={manualVoiceUri || activeVoice?.voiceURI || ""}
                      onChange={(e) => setManualVoiceUri(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-400 focus:outline-none"
                    >
                      {matchingVoices.length === 0 ? (
                        <option value="">Default Browser Voice</option>
                      ) : (
                        matchingVoices.map((v) => (
                          <option key={v.voiceURI} value={v.voiceURI}>
                            {v.name} ({v.lang})
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                </div>
              </div>

              {/* Emotion-Synced Gesture Visualizer Stage (Original Abstract Avatar) */}
              <div className="flex flex-col sm:flex-row items-center gap-4 rounded-xl border border-slate-800 bg-slate-950/90 px-4 py-3.5">
                <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
                  {speakingState === "SPEAKING" && (
                    <span
                      className="absolute inset-0 rounded-full"
                      style={{
                        border: `2px solid ${selectedEmotion.accentHex}`,
                        animation: `evsHaloPulse ${selectedEmotion.waveSpeedMs}ms ease-out infinite`,
                      }}
                    />
                  )}
                  <div
                    className="flex h-14 w-14 items-center justify-center rounded-full border-2 text-2xl shadow-lg transition-transform"
                    style={{
                      borderColor: selectedEmotion.accentHex,
                      background: `radial-gradient(circle at 35% 30%, ${selectedEmotion.accentHex}44, #0f172a 72%)`,
                      animation:
                        speakingState === "SPEAKING"
                          ? `evsOrbBreath ${Math.max(380, Math.round(selectedEmotion.waveSpeedMs / activeBurstBoost))}ms ease-in-out infinite`
                          : "none",
                    }}
                    aria-hidden="true"
                  >
                    {selectedEmotion.badge}
                  </div>
                </div>

                <div className="flex-1 w-full min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-white">
                      {selectedEmotion.label}{" "}
                      <span className="font-normal text-slate-400">
                        • {speakingState === "SPEAKING" ? "Gesture Active" : speakingState === "PAUSED" ? "Holding Pause" : "Ready"}
                      </span>
                    </span>
                    <span
                      className="rounded-full border px-2.5 py-0.5 text-[10px] font-medium"
                      style={{
                        borderColor: `${selectedEmotion.accentHex}66`,
                        color: selectedEmotion.accentHex,
                      }}
                    >
                      {selectedEmotion.gestureCue}
                    </span>
                  </div>

                  {/* 16-bar emotion-synced voice rhythm waveform */}
                  <div className="flex h-9 items-end justify-between gap-1 px-0.5" aria-hidden="true">
                    {Array.from({ length: 16 }).map((_, idx) => {
                      const heightPct = Math.round(
                        Math.min(
                          100,
                          (38 + ((idx * 29) % 58)) * selectedEmotion.waveScale * (speakingState === "SPEAKING" ? activeBurstBoost : 0.45)
                        )
                      );
                      const delayMs = (idx * 75) % 600;
                      const durMs = Math.max(320, Math.round((selectedEmotion.waveSpeedMs * (0.72 + ((idx * 17) % 35) / 100)) / activeBurstBoost));
                      return (
                        <span
                          key={idx}
                          className="w-full rounded-full origin-bottom transition-all"
                          style={{
                            height: `${heightPct}%`,
                            backgroundColor: selectedEmotion.accentHex,
                            opacity: speakingState === "SPEAKING" ? 0.95 : speakingState === "PAUSED" ? 0.5 : 0.25,
                            animation:
                              speakingState === "SPEAKING"
                                ? `evsWaveBar ${durMs}ms ease-in-out ${delayMs}ms infinite`
                                : "none",
                          }}
                        />
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Emotion presets */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-200">
                  Emotion &amp; Delivery Style
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {EMOTION_PRESETS.map((preset) => {
                    const active = preset.id === emotionId;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleSelectEmotion(preset)}
                        title={preset.description}
                        className={`rounded-xl border px-3 py-2 text-left transition cursor-pointer ${
                          active
                            ? "border-fuchsia-400 bg-fuchsia-500/20 text-white shadow"
                            : "border-slate-700/80 bg-slate-950/70 text-slate-300 hover:border-indigo-400/60 hover:bg-slate-800/70"
                        }`}
                      >
                        <div className="text-xs font-bold flex items-center gap-1.5">
                          <span>{preset.badge}</span>
                          <span className="truncate">{preset.label}</span>
                        </div>
                        <div className="mt-0.5 text-[10px] text-slate-400 line-clamp-1">
                          {preset.rate}x • p:{preset.pitch}
                        </div>
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] text-slate-400">{selectedEmotion.description}</p>
              </div>

              {/* Script input */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="voice-studio-script" className="text-xs font-semibold text-slate-200">
                    Your Script
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      stopPlayback();
                      setScriptText(selectedLang.sampleScript);
                      setStatusMsg(`Loaded ${selectedLang.label} sample script.`);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-300 hover:text-indigo-200 cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" /> Load Sample Script
                  </button>
                </div>
                <textarea
                  id="voice-studio-script"
                  rows={4}
                  value={scriptText}
                  onChange={(e) => setScriptText(e.target.value)}
                  placeholder="Type your script here... Use '!' for excitement, '?' for questions, and '...' for dramatic pauses."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span>Tip: Use &ldquo;...&rdquo; for dramatic pauses and &ldquo;!&rdquo; for emphasis.</span>
                  <span>
                    {scriptText.length} chars • {segments.length} sentence{segments.length === 1 ? "" : "s"}
                  </span>
                </div>
              </div>

              {/* Fine-tune sliders */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 text-xs">
                <label className="space-y-1">
                  <span className="flex justify-between text-slate-300">
                    <span>Speed</span>
                    <span className="font-mono text-emerald-300">{rate.toFixed(2)}x</span>
                  </span>
                  <input
                    type="range"
                    min={0.6}
                    max={1.5}
                    step={0.02}
                    value={rate}
                    onChange={(e) => setRate(Number(e.target.value))}
                    className="w-full accent-indigo-500"
                  />
                </label>
                <label className="space-y-1">
                  <span className="flex justify-between text-slate-300">
                    <span>Pitch</span>
                    <span className="font-mono text-emerald-300">{pitch.toFixed(2)}</span>
                  </span>
                  <input
                    type="range"
                    min={0.6}
                    max={1.4}
                    step={0.02}
                    value={pitch}
                    onChange={(e) => setPitch(Number(e.target.value))}
                    className="w-full accent-fuchsia-500"
                  />
                </label>
                <label className="space-y-1">
                  <span className="flex justify-between text-slate-300">
                    <span>Pause</span>
                    <span className="font-mono text-emerald-300">{pauseMs}ms</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={1200}
                    step={20}
                    value={pauseMs}
                    onChange={(e) => setPauseMs(Number(e.target.value))}
                    className="w-full accent-indigo-500"
                  />
                </label>
                <label className="space-y-1">
                  <span className="flex justify-between text-slate-300">
                    <span>Volume</span>
                    <span className="font-mono text-emerald-300">{Math.round(volume * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    min={0.2}
                    max={1}
                    step={0.05}
                    value={volume}
                    onChange={(e) => setVolume(Number(e.target.value))}
                    className="w-full accent-emerald-500"
                  />
                </label>
              </div>

              {/* Live sentence preview */}
              {segments.length > 0 && activeSegIdx >= 0 && (
                <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3.5 py-2.5 text-xs text-slate-200 space-y-1">
                  <div className="text-[10px] font-mono uppercase tracking-wide text-indigo-300">
                    Now Speaking ({activeSegIdx + 1}/{segments.length})
                  </div>
                  <div className="leading-relaxed">
                    {segments.map((seg, i) => (
                      <span
                        key={i}
                        className={
                          i === activeSegIdx
                            ? "rounded bg-fuchsia-500/30 px-1 py-0.5 text-white font-semibold"
                            : "text-slate-400"
                        }
                      >
                        {seg}{" "}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Playback controls */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!supported || speakingState === "SPEAKING"}
                    onClick={handlePlay}
                    className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 cursor-pointer"
                  >
                    <Play className="h-4 w-4" />
                    {speakingState === "PAUSED" ? "Resume" : "Speak Script"}
                  </button>
                  <button
                    type="button"
                    disabled={speakingState !== "SPEAKING"}
                    onClick={handlePause}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-600 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                  >
                    <Pause className="h-4 w-4" /> Pause
                  </button>
                  <button
                    type="button"
                    disabled={speakingState === "IDLE"}
                    onClick={stopPlayback}
                    className="inline-flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-2.5 text-sm font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-40 cursor-pointer"
                  >
                    <Square className="h-4 w-4" /> Stop
                  </button>
                </div>

                {statusMsg && (
                  <span className="text-[11px] font-medium text-emerald-300">{statusMsg}</span>
                )}
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-400">
                Runs 100% locally in your browser using original synthetic voices (no script data leaves your device, no celebrity voice cloning/impersonation). For downloadable studio audio files, connect a licensed TTS provider API.
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
