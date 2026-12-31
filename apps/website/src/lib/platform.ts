export type OsKey = 'windows' | 'macos' | 'linux' | 'unknown';

interface NavigatorUADataLike {
  platform?: string;
  getHighEntropyValues?: (hints: string[]) => Promise<{ platform?: string; architecture?: string; bitness?: string }>;
}

function nav(): Navigator & { userAgentData?: NavigatorUADataLike } {
  return navigator as Navigator & { userAgentData?: NavigatorUADataLike };
}

export function detectOS(): OsKey {
  if (typeof navigator === 'undefined') return 'unknown';
  const uaData = nav().userAgentData;
  const platform = (uaData?.platform || navigator.platform || '').toLowerCase();
  const ua = navigator.userAgent.toLowerCase();
  if (platform.includes('win') || ua.includes('windows')) return 'windows';
  if (platform.includes('mac') || ua.includes('mac os') || ua.includes('macintosh')) return 'macos';
  if (platform.includes('linux') || ua.includes('linux') || ua.includes('x11')) return 'linux';
  return 'unknown';
}

/** Best-effort architecture detection. Defaults to the most common architecture for the OS. */
export async function detectArch(): Promise<'arm64' | 'x64' | 'unknown'> {
  const os = detectOS();
  try {
    const uaData = nav().userAgentData;
    if (uaData?.getHighEntropyValues) {
      const values = await uaData.getHighEntropyValues(['architecture', 'bitness']);
      const arch = (values.architecture || '').toLowerCase();
      if (arch === 'arm') return 'arm64';
      if (arch === 'x86' && values.bitness === '64') return 'x64';
    }
  } catch {
    // High-entropy values are optional.
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/aarch64|arm64|armv8/i.test(ua)) return 'arm64';
  if (os === 'macos') return 'arm64';
  return os === 'unknown' ? 'unknown' : 'x64';
}

export function osLabel(os: OsKey): string {
  switch (os) {
    case 'windows':
      return 'Windows';
    case 'macos':
      return 'macOS';
    case 'linux':
      return 'Linux';
    default:
      return 'your platform';
  }
}

export function osInstallKind(os: OsKey): string {
  switch (os) {
    case 'windows':
      return 'Windows 10 and 11 · x64';
    case 'macos':
      return 'macOS 11 or later · Apple Silicon and Intel';
    case 'linux':
      return 'Linux x86-64 · WebKitGTK 4.1';
    default:
      return 'Windows, macOS and Linux';
  }
}
