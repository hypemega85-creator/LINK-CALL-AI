export type AssistantCallMode =
  | 'ringing'
  | 'ai_handling'
  | 'user_live'
  | 'ended'
  | 'declined'
  | 'missed';

export type AssistantGreetingStyle = 'warm' | 'concise' | 'screening';

export type AudioRouteMode = 'speaker' | 'earpiece';

export interface AssistantTranscriptEntry {
  id: string;
  speaker: 'caller' | 'elizabeth' | 'user';
  text: string;
  timestamp: number;
}

export interface AssistantSettings {
  ownerName: string;
  autoAnswerEnabled: boolean;
  autoAnswerDelaySec: number;
  screenUnknownOnly: boolean;
  trustedCallers: string[];
  greetingStyle: AssistantGreetingStyle;
}

export interface AssistantCallRecord {
  id: string;
  callerName: string;
  callerNumber: string;
  mode: AssistantCallMode;
  startedAt: number;
  answeredAt: number | null;
  takenOverAt: number | null;
  endedAt: number | null;
  durationSec: number;
  handledBy: 'elizabeth' | 'user' | 'mixed' | 'declined' | 'missed';
  summary: string;
  transcript: AssistantTranscriptEntry[];
}

export interface ActiveAssistantCall {
  id: string;
  lineId: string;
  callerName: string;
  callerNumber: string;
  mode: AssistantCallMode;
  startedAt: number;
  answeredAt: number | null;
  takenOverAt: number | null;
  isTrustedCaller: boolean;
  autoAnswerAt: number | null;
  ownerMicMuted: boolean;
  transcript: AssistantTranscriptEntry[];
}

export interface AssistantBootstrapPayload {
  authenticated: boolean;
  requiresPairing?: boolean;
  lineId: string;
  ownerToken?: string;
  bridgeSecretPreview?: string;
  settings?: AssistantSettings;
  calls?: AssistantCallRecord[];
  activeCall?: ActiveAssistantCall | null;
}

export interface AudioOutputDeviceInfo {
  deviceId: string;
  label: string;
}

export interface AssistantPermissionsState {
  microphone: 'granted' | 'denied' | 'prompt' | 'unknown';
  notifications: NotificationPermission | 'unsupported';
  speakerSinkSupported: boolean;
  outputDevices: AudioOutputDeviceInfo[];
}
