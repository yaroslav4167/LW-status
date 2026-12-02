export interface EquipmentInfo {
  id: string;
  name: string;
  icon: string;
  enabled?: boolean;
}

export interface EquipmentSample extends EquipmentInfo {
  excludedFromStats?: boolean;
  correction?: {reason: string; originalAvailable: 'Offline'; runId: string; correctedAt: number};
  available: 'Online' | 'Offline' | 'Unknown';
  checkSource?: 'direct' | 's4' | 's3';
  latency: number | null;
}

export interface HistorySample {
  timestamp: number;
  players: number | null;
  playersSource?: 'direct' | 's4' | 's3' | null;
  playerCorrection?: {reason: string; originalPlayers: null; runId: string; correctedAt: number};
  equipment: EquipmentSample[] | null;
}

export interface HistoryResponse {
  from: number;
  to: number;
  interval: number;
  // Optional during rolling deployment: old APIs only supplied samples.
  equipment?: EquipmentInfo[];
  excludedChecks?: number;
  samples: HistorySample[];
}
