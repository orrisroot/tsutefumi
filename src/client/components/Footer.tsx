import { ExternalLink, Scale } from "lucide-react";
import { interpolate, useI18n } from "../i18n";

const APP_VERSION = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.1.0";
const APP_LICENSE = typeof __APP_LICENSE__ !== "undefined" ? __APP_LICENSE__ : "MIT";
const APP_REPO_URL =
  typeof __APP_REPO_URL__ !== "undefined"
    ? __APP_REPO_URL__
    : "https://github.com/orrisroot/tsutefumi";

function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

interface FooterProps {
  className?: string;
}

export function Footer({ className = "" }: FooterProps) {
  const { messages } = useI18n();
  const f = messages.footer;

  const licenseUrl = `${APP_REPO_URL}/blob/main/LICENSE`;
  const issuesUrl = `${APP_REPO_URL}/issues`;

  return (
    <footer
      className={`border-t border-slate-200/75 pt-4 text-xs text-slate-600 dark:border-slate-800/80 dark:text-slate-400 ${className}`}
    >
      <div className="flex flex-col items-center justify-between gap-2.5 sm:flex-row">
        <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 sm:justify-start">
          <span className="font-semibold tracking-tight text-slate-700 dark:text-slate-300">
            TsuteFumi
          </span>
          <span
            title={interpolate(f.versionTitle, { version: APP_VERSION })}
            className="rounded-full border border-slate-200/85 bg-white/80 px-2 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums backdrop-blur-xs dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-300"
          >
            v{APP_VERSION}
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
            ·
          </span>
          <span>&copy; 2026 Yoshihiro OKUMURA</span>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 sm:justify-end">
          <a
            href={licenseUrl}
            target="_blank"
            rel="noopener noreferrer"
            title={interpolate(f.licenseLinkTitle, { license: APP_LICENSE })}
            className="inline-flex items-center gap-1.5 transition-colors hover:text-teal-700 dark:hover:text-teal-400"
          >
            <Scale className="h-3.5 w-3.5" />
            <span>{interpolate(f.licenseLabel, { license: APP_LICENSE })}</span>
          </a>

          <a
            href={APP_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            title={f.githubLinkTitle}
            className="inline-flex items-center gap-1.5 transition-colors hover:text-teal-700 dark:hover:text-teal-400"
          >
            <GitHubIcon className="h-3.5 w-3.5" />
            <span>{f.githubLabel}</span>
          </a>

          <a
            href={issuesUrl}
            target="_blank"
            rel="noopener noreferrer"
            title={f.issuesLinkTitle}
            className="inline-flex items-center gap-1 transition-colors hover:text-teal-700 dark:hover:text-teal-400"
          >
            <span>{f.issuesLabel}</span>
            <ExternalLink className="h-3 w-3 opacity-75" />
          </a>
        </div>
      </div>
    </footer>
  );
}
