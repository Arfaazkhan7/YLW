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
      turnComplete: (sequence: number) => void;
      };
      animations: {
        list: () => Promise<YlwAnimationAsset[]>;
      };
      window: {
        moveBy: (x: number, y: number) => void;
        setDragging: (active: boolean) => void;
        setInteractionPaused: (active: boolean) => void;
        captureOutsideClicks: (active: boolean) => void;
        setInteractionRegions: (regions: YlwInteractionRegion[]) => void;
        testWalk: (direction: WalkDirection) => void;
        getWalkState: () => Promise<WalkState>;
        getAvatarPosition: () => Promise<AvatarOverlayPosition>;
        showContextMenu: () => void;
        hide: () => void;
      };
      onSettingsChanged: (listener: () => void) => () => void;
      onAvatarChanged: (listener: () => void) => () => void;
      onGreeting: (listener: (message: string) => void) => () => void;
      onOpenSettings: (listener: () => void) => () => void;
      onOpenAnimationPanel: (listener: () => void) => () => void;
      onWalkState: (listener: (state: WalkState) => void) => () => void;
      onAvatarPosition: (listener: (position: AvatarOverlayPosition) => void) => () => void;
    };
  }

  interface YlwSettings {
    schemaVersion: 5;
    avatarKind: 'observer' | 'vrm';
    avatarPath?: string;
    clickThrough: boolean;
    autonomousWalking: boolean;
    mouseFollow: boolean;
    mouseFollowSpeed: number;
    mouseFollowDistance: number;
    avatarScale: number;
    startWithWindows: boolean;
    lastBounds?: { x: number; y: number; width: number; height: number };
    lastAvatarPosition?: { x: number; y: number };
  }

  interface YlwAnimationAsset {
    id: string;
    category: 'dance' | 'greetings' | 'idle' | 'moves' | 'reaction' | 'custom';
    name: string;
    duration: number | null;
    formatVersion: string | null;
  }

  type WalkDirection = 'LEFT' | 'RIGHT';
  type WalkState = {
    phase: 'IDLE' | 'TURNING' | 'WALKING' | 'STOPPING';
    direction: WalkDirection | null;
    /** Radians: 0 faces screen-down/viewer, +PI/2 faces screen-right. */
    facingAngle?: number;
    sequence: number;
  };

  type AvatarOverlayPosition = { x: number; y: number };
  type YlwInteractionRegion = { x: number; y: number; width: number; height: number };
}
