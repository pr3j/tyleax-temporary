import { useState, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../core/i18n";

// No props needed - reloads window after successful license

export function LicenseScreen() {
  const { t, language, setLanguage } = useI18n();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setSelectedFile(file);
      setError(null);
      setSuccess(false);
    }
  }, []);

const handleVerify = async () => {
        if (!selectedFile) {
          setError(t("license.invalid"));
          return;
        }

        setVerifying(true);
        setError(null);

        try {
          const text = await selectedFile.text();
          const result = await invoke<{
            success: boolean;
            licensed?: boolean;
            error?: string;
          }>("activate_license", { licenseJson: text });

      if (result.success && result.licensed) {
        setSuccess(true);
        setTimeout(() => {
          window.location.reload();
        }, 1000);
      } else {
            setError(result.error || t("license.invalid"));
          }
        } catch (err) {
          setError(t("license.invalid"));
        } finally {
          setVerifying(false);
        }
      };

  const switchLanguage = (lang: "en" | "fa") => {
    setLanguage(lang);
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-surface px-4">
      <div className="w-full max-w-md rounded-xl border border-hairline bg-elevated p-8">
        <div className="mb-6 flex items-center justify-between">
          <h1 className="text-xl font-semibold text-ink">{t("license.title")}</h1>
          <div className="flex gap-1" role="group" aria-label={t("license.language")}>
            <button
              onClick={() => switchLanguage("en")}
              className={`px-3 py-1.5 rounded-md text-[12px] font-medium transition-colors ${
                language === "en"
                  ? "bg-accent text-accent-foreground"
                  : "text-ink-muted hover:text-ink"
              }`}
              aria-pressed={language === "en"}
            >
              EN
            </button>
            <button
              onClick={() => switchLanguage("fa")}
              className={`px-3 py-1.5 rounded-md text-[12px] font-medium transition-colors ${
                language === "fa"
                  ? "bg-accent text-accent-foreground"
                  : "text-ink-muted hover:text-ink"
              }`}
              aria-pressed={language === "fa"}
            >
              FA
            </button>
          </div>
        </div>

        <p className="mb-6 text-[13px] text-ink-muted">{t("license.subtitle")}</p>

        {success && (
          <div className="mb-4 rounded-md bg-success/10 p-3 text-success text-[13px] text-center">
            {t("license.success")}
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-md bg-danger/10 p-3 text-danger text-[13px] text-center" role="alert">
            {error}
          </div>
        )}

        <div className="space-y-4">
          <label className="block">
            <input
              type="file"
              accept=".json,.lic"
              onChange={handleFileSelect}
              className="sr-only"
              id="license-file"
              disabled={verifying || success}
            />
            <button
              type="button"
              onClick={() => document.getElementById("license-file")?.click()}
              disabled={verifying || success}
              className="w-full rounded-md border border-hairline bg-surface px-4 py-3 text-center text-[13px] text-ink transition-colors hover:border-accent hover:bg-elevated disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {verifying ? (
                <>
                  <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  {t("license.verifying")}
                </>
              ) : (
                t("license.selectFile")
              )}
            </button>
          </label>

          {selectedFile && !verifying && !success && (
            <p className="text-[12px] text-ink-muted text-center truncate">
              Selected: {selectedFile.name}
            </p>
          )}

          {selectedFile && !verifying && !success && (
            <button
              onClick={handleVerify}
              className="w-full rounded-md bg-accent px-4 py-2 text-[13px] font-medium text-accent-foreground hover:opacity-90 transition-opacity"
            >
              Verify License
            </button>
          )}
        </div>

        <p className="mt-6 text-[11px] text-ink-muted text-center">
          Need a license? Visit <a href="https://dahgan.com" className="underline hover:text-accent" target="_blank" rel="noopener">dahgan.com</a>
        </p>
      </div>
    </div>
  );
}