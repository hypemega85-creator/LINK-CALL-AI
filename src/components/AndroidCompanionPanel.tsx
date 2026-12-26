import { useEffect, useState } from 'react';
import {
  Bluetooth,
  BrainCircuit,
  ChevronDown,
  ChevronUp,
  Download,
  FileCode2,
  Mic,
  RefreshCw,
  Smartphone,
  Waves,
  Zap,
} from 'lucide-react';
import { apiUrl } from '../config/runtimeConfig';

interface FeatureItem {
  id: string;
  label: string;
  detail: string;
}

interface CompanionFileEntry {
  path: string;
  bytes: number;
}

interface CompanionManifest {
  projectName: string;
  minSdk: number;
  targetSdk: number;
  totalBytes: number;
  files: CompanionFileEntry[];
  features: FeatureItem[];
}

function featureIcon(id: string) {
  switch (id) {
    case 'background_listening':
      return Mic;
    case 'two_way_voice':
      return Waves;
    case 'instant_interruption':
      return Zap;
    case 'bluetooth_routing':
      return Bluetooth;
    case 'auto_reconnect':
      return RefreshCw;
    case 'memory_sync':
      return BrainCircuit;
    default:
      return Smartphone;
  }
}

export function AndroidCompanionPanel() {
  const [manifest, setManifest] = useState<CompanionManifest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showFiles, setShowFiles] = useState(false);

  useEffect(() => {
    let active = true;
    fetch(apiUrl('/api/companion/android/manifest'))
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<CompanionManifest>;
      })
      .then((data) => {
        if (active) setManifest(data);
      })
      .catch(() => {
        if (active) setError('Unable to load Android Companion details.');
      });
    return () => {
      active = false;
    };
  }, []);

  const totalKb = manifest ? Math.max(1, Math.round(manifest.totalBytes / 1024)) : 0;

  return (
    <section className="rounded-2xl border border-purple-400/20 bg-[#050408]/90 p-4 space-y-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-purple-300">
            <Smartphone className="h-3.5 w-3.5 shrink-0" />
            <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-white/85">
              Elizabeth for Android
            </h3>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-white/55">
            Minimal purple-and-black voice companion with persistent background
            listening, Bluetooth support, and instant interruption.
          </p>
        </div>

        <a
          href={apiUrl('/api/companion/android/download')}
          download="elizabeth-android-companion.zip"
          className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-[#8B5CF6] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#7C3AED]"
        >
          <Download className="h-3.5 w-3.5" />
          <span>Download ZIP</span>
        </a>
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}

      {manifest && (
        <>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {manifest.features.map((feat) => {
              const Icon = featureIcon(feat.id);
              return (
                <div
                  key={feat.id}
                  className="flex items-start gap-2.5 rounded-xl border border-white/[0.06] bg-white/[0.025] px-3 py-2.5"
                >
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#8B5CF6]/15 text-purple-300">
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-white/90">
                      {feat.label}
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-white/45">
                      {feat.detail}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>

          <div>
            <button
              type="button"
              onClick={() => setShowFiles((prev) => !prev)}
              className="flex w-full items-center justify-between rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-2 text-xs text-white/70 transition-colors hover:bg-white/[0.05]"
            >
              <span className="inline-flex items-center gap-1.5">
                <FileCode2 className="h-3.5 w-3.5 text-purple-300" />
                <span>
                  Android Studio project ({manifest.files.length} files · {totalKb} KB ·
                  API {manifest.minSdk}–{manifest.targetSdk})
                </span>
              </span>
              {showFiles ? (
                <ChevronUp className="h-4 w-4 text-white/45" />
              ) : (
                <ChevronDown className="h-4 w-4 text-white/45" />
              )}
            </button>

            {showFiles && (
              <div className="mt-2 max-h-48 overflow-y-auto rounded-xl border border-white/[0.07] bg-[#0B0812] px-3 py-2 space-y-1">
                {manifest.files.map((f) => (
                  <div
                    key={f.path}
                    className="flex items-center justify-between gap-2 font-mono-tabular text-[11px]"
                  >
                    <span className="truncate text-white/70">{f.path}</span>
                    <span className="shrink-0 text-white/35">
                      {Math.max(1, Math.round(f.bytes / 1024))} KB
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
