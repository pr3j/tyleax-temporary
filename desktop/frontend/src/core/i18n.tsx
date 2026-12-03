import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

type Language = "en" | "fa";

interface Translations {
  [key: string]: string;
}

const translations: Record<Language, Translations> = {
  en: {
    // Settings - About section
    "about.title": "About Tyleax",
    "about.developer": "Developed by Mohsen Jafari (mh3n.com) from DAHGAN (dahgan.com).",
    "about.description": "Tyleax is a typography workspace for designers and developers. Organize, compare, and manage fonts with a powerful set of tools including collections, moodboards, brand systems, and AI-assisted curation. Built for precision typography workflows.",
    "about.version": "Version",
    "about.firstPublished": "First published",
    "about.lastUpdated": "Last updated",
    "about.buildInfo": "Build information",
    
    // License screen
    "license.title": "License Required",
    "license.subtitle": "Tyleax requires a valid license file to run. Please select your license file to continue.",
    "license.selectFile": "Select License File",
    "license.verifying": "Verifying license...",
    "license.invalid": "Invalid license file. Please check the file and try again.",
    "license.expired": "License has expired.",
    "license.success": "License verified successfully. Welcome to Tyleax!",
    "license.language": "Language",
    
    // Common
    "common.ok": "OK",
    "common.cancel": "Cancel",
    "common.error": "Error",
    "common.loading": "Loading...",
  },
  fa: {
    // Settings - About section
    "about.title": "درباره تایلکس",
    "about.developer": "توسعه‌دهنده: محسن جعفری (mh3n.com) از داهگان (dahgan.com).",
    "about.description": "تایلکس یک فضای کار تایپوگرافی برای طراحان و توسعه‌دهندگان است. فونت‌ها را با مجموعه‌ای قدرتمند از ابزارها از جمله مجموعه‌ها، مودبوردها، سیستم‌های برند، و نگهداری با کمک هوش مصنوعی، سازماندهی، مقایسه، و مدیریت کنید. ساخته شده برای گردش کارهای تایپوگرافی دقیق.",
    "about.version": "نسخه",
    "about.firstPublished": "اولین انتشار",
    "about.lastUpdated": "آخرین بروزرسانی",
    "about.buildInfo": "اطلاعات ساخت",
    
    // License screen
    "license.title": "مجوز لازم است",
    "license.subtitle": "تایلکس برای اجرا به یک فایل مجوز معتبر نیاز دارد. لطفاً فایل مجوز خود را انتخاب کنید تا ادامه دهید.",
    "license.selectFile": "انتخاب فایل مجوز",
    "license.verifying": "در حال بررسی مجوز...",
    "license.invalid": "فایل مجوز نامعتبر است. لطفاً فایل را بررسی کنید و دوباره تلاش کنید.",
    "license.expired": "مجوز منقضی شده است.",
    "license.success": "مجوز با موفقیت تایید شد. به تایلکس خوش آمدید!",
    "license.language": "زبان",
    
    // Common
    "common.ok": "تایید",
    "common.cancel": "انصراف",
    "common.error": "خطا",
    "common.loading": "در حال بارگذاری...",
  },
};

interface I18nContextValue {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: (key: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

const STORAGE_KEY = "tyleax.language";

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() => {
    if (typeof window !== "undefined") {
      const stored = localStorage.getItem(STORAGE_KEY) as Language | null;
      if (stored === "en" || stored === "fa") return stored;
    }
    return "en";
  });

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, language);
    document.documentElement.lang = language;
    document.documentElement.dir = language === "fa" ? "rtl" : "ltr";
  }, [language]);

  const setLanguage = (lang: Language) => {
    setLanguageState(lang);
  };

  const t = (key: string): string => {
    return translations[language][key] ?? key;
  };

  return (
    <I18nContext.Provider value={{ language, setLanguage, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used within an I18nProvider");
  return ctx;
}