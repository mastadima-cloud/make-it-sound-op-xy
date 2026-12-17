interface Window {
  opxyDesktop?: {
    platform: string;
    startWasapiBridge(): Promise<void>;
    stopWasapiBridge(): Promise<void>;
    copyText(text: string): Promise<void>;
  };
}
