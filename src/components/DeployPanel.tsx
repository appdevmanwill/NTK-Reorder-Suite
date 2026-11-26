import React, { useMemo, useState } from 'react';
import { Cloud, Copy, Check, Download, Laptop, ShieldCheck, Smartphone } from 'lucide-react';
import type { PublicAppConfig } from '../types';
import { triggerFileDownload } from '../audio/audioTools';
import {
  generateCapacitorConfig,
  generateCloudflareWorkerCode,
  generateWranglerToml,
} from '../utils/deployBundleGenerator';

export const DeployPanel: React.FC<{ config: PublicAppConfig }> = ({ config }) => {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const bundle = useMemo(
    () => ({
      workerJs: generateCloudflareWorkerCode(config),
      wranglerToml: generateWranglerToml(config.policies.appName),
      capacitorConfig: generateCapacitorConfig(config.policies.appName),
    }),
    [config]
  );

  const copyText = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const downloadText = (filename: string, content: string, type = 'text/plain') => {
    triggerFileDownload(new Blob([content], { type }), filename);
  };

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            Deployment &amp; Native App Packaging
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Generated 100% locally in-browser with zero network calls. Export configuration files for optional Cloudflare Workers proxying or standalone mobile/desktop packaging.
          </p>
        </div>

        <div className="p-3.5 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-start gap-2.5 text-xs text-emerald-900 dark:text-emerald-200">
          <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <strong>100% Self-Sufficient Offline Bundle:</strong> Local DM Sans, Plus Jakarta Sans &amp; JetBrains Mono fonts, Web Audio 7-Band EQ, 8-Channel Individual Sound Mixer, stereo WAV/MP3 encoders, JSZip backup/restore, and rule-based notes &amp; VAD are all bundled and precached inside this PWA — zero external CDNs required on new devices.
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Card 1: Cloudflare Worker Export */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-blue-600 dark:text-blue-400 mb-4">
              <Cloud className="w-5 h-5" aria-hidden="true" />
            </div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Optional Cloudflare AI Proxy
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
              Only needed if turning on Optional Online AI Mode across office devices. Keeps API keys off worker browsers with 100,000 free requests/day.
            </p>
            <ol className="mt-4 space-y-1.5 text-xs text-slate-600 dark:text-slate-300 list-decimal list-inside">
              <li>Download <code className="font-mono">worker.js</code> and <code className="font-mono">wrangler.toml</code>.</li>
              <li>Run <code className="font-mono">npx wrangler secret put GROQ_KEYS</code>.</li>
              <li>Deploy with <code className="font-mono">npx wrangler deploy</code>.</li>
            </ol>
          </div>

          <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => downloadText('worker.js', bundle.workerJs, 'application/javascript')}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold hover:bg-slate-800 dark:hover:bg-white cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              worker.js
            </button>
            <button
              type="button"
              onClick={() => downloadText('wrangler.toml', bundle.wranglerToml)}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              wrangler.toml
            </button>
          </div>
        </div>

        {/* Card 2: Capacitor Mobile Packaging */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-blue-600 dark:text-blue-400 mb-4">
              <Smartphone className="w-5 h-5" aria-hidden="true" />
            </div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Android &amp; iOS Native App (Capacitor)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
              Wrap the built self-hosted <code className="font-mono">dist/</code> bundle directly into an installable offline Android APK or iOS IPA.
            </p>
            <ol className="mt-4 space-y-1.5 text-xs text-slate-600 dark:text-slate-300 list-decimal list-inside">
              <li>Place <code className="font-mono">capacitor.config.json</code> in project root.</li>
              <li>Run <code className="font-mono">npm run build &amp;&amp; npx cap add android</code>.</li>
              <li>Open in Android Studio or Xcode via <code className="font-mono">npx cap open</code>.</li>
            </ol>
          </div>

          <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() =>
                downloadText('capacitor.config.json', bundle.capacitorConfig, 'application/json')
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold hover:bg-slate-800 dark:hover:bg-white cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              capacitor.config.json
            </button>
            <button
              type="button"
              onClick={() => void copyText('cap', bundle.capacitorConfig)}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              {copiedKey === 'cap' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === 'cap' ? 'Copied' : 'Copy JSON'}
            </button>
          </div>
        </div>

        {/* Card 3: Portable Air-Gapped Bundle */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-blue-600 dark:text-blue-400 mb-4">
              <Laptop className="w-5 h-5" aria-hidden="true" />
            </div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Portable Zero-Internet Package
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
              Copy the self-contained <code className="font-mono">NTK-Reorder-Suite-Offline/</code> folder to any USB drive or new PC and launch with zero internet and zero <code className="font-mono">npm install</code>.
            </p>
            <ol className="mt-4 space-y-1.5 text-xs text-slate-600 dark:text-slate-300 list-decimal list-inside">
              <li>Build portable folder: <code className="font-mono">npm run build:portable</code>.</li>
              <li>Double-click <code className="font-mono">Start-NTK-Reorder-Suite.bat</code> (Windows).</li>
              <li>Desktop/Phone: click <strong>Install App</strong> for offline PWA icon.</li>
            </ol>
          </div>

          <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => void copyText('worker', bundle.workerJs)}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              {copiedKey === 'worker' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === 'worker' ? 'Copied worker.js' : 'Copy Worker Source'}
            </button>
          </div>
        </div>
      </div>

      {/* Live Preview of Generated Worker Code */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Optional Cloudflare Worker Source (<code className="font-mono text-xs">worker.js</code>)
          </h3>
        </div>
        <pre className="text-xs font-mono text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto max-h-72 leading-relaxed">
          {bundle.workerJs}
        </pre>
      </div>
    </div>
  );
};
