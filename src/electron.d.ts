interface Window {
  opxyDesktop?: {
    platform: string;
    startWasapiBridge(): Promise<void>;
    stopWasapiBridge(): Promise<void>;
  };
}
