export interface ServerStatusInterface {
  available: 'Online' | 'Offline' | 'Unknown',
  checkSource?: 'direct' | 's4' | 's3',
  icon: string,
  name: string
}
