export type EnvironmentId = 'office-meeting';

export interface EnvironmentPreset {
  id: EnvironmentId;
  label: string;
  defaultMixGain: number;
  onlineToneInstruction: string;
  offlineToneHint: string;
  prosodyShift: {
    pitchOffset: number;
    rateOffset: number;
    volumeScale: number;
  };
}

export const BANK_OFFICE_ENVIRONMENT: EnvironmentPreset = {
  id: 'office-meeting',
  label: 'Bank Office',
  defaultMixGain: 0.3,
  onlineToneInstruction:
    'Setting: Inside your realistic local bank branch office at your desk and near the meeting rooms, with softly muted background ambience—colleagues chatting down the hall, occasional laughter, distant phone conversations, desk phones ringing, keyboard typing, footsteps, and quick workplace interruptions. Your voice stays clear and dominant in the foreground; occasionally react briefly and naturally when a nearby colleague (Marcus or Sarah) speaks to you or interrupts, then smoothly continue the call.',
  offlineToneHint:
    'Setting: Inside your local bank office at your desk with colleagues Marcus and Sarah nearby, soft office chatter, typing, phones ringing, and footsteps.',
  prosodyShift: { pitchOffset: 0.0, rateOffset: 0.01, volumeScale: 0.96 },
};

export const ENVIRONMENTS: EnvironmentPreset[] = [BANK_OFFICE_ENVIRONMENT];

export const ENVIRONMENT_MAP: Record<EnvironmentId, EnvironmentPreset> = {
  'office-meeting': BANK_OFFICE_ENVIRONMENT,
};

export function sanitizeEnvironmentId(_raw?: unknown): EnvironmentId {
  return 'office-meeting';
}
