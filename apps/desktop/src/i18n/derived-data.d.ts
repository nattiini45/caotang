declare module 'virtual:caotang/i18n-stats' {
  interface InterfaceLanguageStats {
    readonly sourceLocale: string;
    readonly locales: Readonly<Record<string, { readonly completion: number }>>;
  }

  const stats: InterfaceLanguageStats;
  export default stats;
}

declare module 'virtual:caotang/guide-status' {
  interface GuideSectionStatus {
    readonly hash: string;
    readonly anchor: string;
  }

  const status: {
    readonly sourceLocale: string;
    readonly locales: Readonly<Record<string, { readonly sections: Readonly<Record<string, GuideSectionStatus>> }>>;
  };
  export default status;
}
