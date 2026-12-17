export {};

declare global {
  interface Window {
    ylw: {
      settings: {
        get: () => Promise<YlwSettings>;
        update: (patch: Partial<Pick<YlwSettings, 'clickThrough' | 'autonomousWalking' | 'avatarScale' | 'startWithWindows'>>) => Promise<YlwSettings>;
      };
      avatar: {
        import: () => Promise<{ ok: boolean; error?: string }>;
        restoreOriginal: () => Promise<{ ok: boolean }>;
        getUrl: () => Promise<string | null>;
      ready: () => void;
      };
      window: {
        moveBy: (x: number, y: number) => void;
        setDragging: (active: boolean) => void;
        showContextMenu: () => void;
        hide: () => void;
      };
      onSettingsChanged: (listener: () => void) => () => void;
      onAvatarChanged: (listener: () => void) => () => void;
      onGreeting: (listener: (message: string) => void) => () => void;
      onOpenSettings: (listener: () => void) => () => void;
      onWalkState: (listener: (state: WalkState) => void) => () => void;
    };
  }

  interface YlwSettings {
    schemaVersion: 1;
    avatarKind: 'built-in' | 'vrm';
    avatarPath?: string;
    clickThrough: boolean;
    autonomousWalking: boolean;
    avatarScale: number;
    startWithWindows: boolean;
    lastBounds?: { x: number; y: number; width: number; height: number };
  }

  type WalkState = 'IDLE' | 'WALKING_LEFT' | 'WALKING_RIGHT' | 'TURNING';
}
