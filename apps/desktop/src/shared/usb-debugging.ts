/**
 * How to turn on USB debugging, per manufacturer.
 *
 * This exists because the generic instructions are wrong on most phones. The
 * menu is called different things, lives in different places, and on Xiaomi it
 * needs a second switch that nobody mentions. An owner who has never done this
 * before will give up at the first instruction that does not match what is on
 * their screen, so we tell them what their phone actually says.
 */
export interface DebuggingGuide {
  /** Manufacturer slug, or 'default' for the generic path. */
  oem: string;
  /** What this manufacturer calls the phone's own name for the setting. */
  heading: string;
  steps: string[];
  /** Extra step this manufacturer needs that most guides omit. */
  gotcha?: string;
}

const GENERIC: string[] = [
  'Open Settings on the phone.',
  'Scroll to the bottom and tap "About phone".',
  'Find "Build number" and tap it seven times.',
  'Go back to Settings, then open "System" and then "Developer options".',
  'Turn on "USB debugging".',
  'Plug the phone into this computer with a USB cable.',
  'On the phone, tap "Allow" when it asks about USB debugging.',
];

export const GUIDES: DebuggingGuide[] = [
  {
    oem: 'samsung',
    heading: 'On a Samsung phone',
    steps: [
      'Open Settings.',
      'Tap "About phone", then "Software information".',
      'Tap "Build number" seven times. Enter your PIN if asked.',
      'Go back to Settings. "Developer options" now appears near the bottom.',
      'Open it and turn on "USB debugging".',
      'Plug the phone into this computer with a USB cable.',
      'Tap "Allow" on the "Allow USB debugging?" prompt.',
    ],
  },
  {
    oem: 'xiaomi',
    heading: 'On a Xiaomi, Redmi or POCO phone',
    steps: [
      'Open Settings.',
      'Tap "About phone".',
      'Tap "OS version" (or "MIUI version") seven times.',
      'Go back to Settings, then "Additional settings", then "Developer options".',
      'Turn on "USB debugging".',
      'Plug the phone into this computer with a USB cable.',
      'Tap "Allow" on the "Allow USB debugging?" prompt.',
    ],
    gotcha:
      'Xiaomi phones need a second switch that most guides do not mention. In Developer options, also turn on "USB debugging (Security settings)". Without it, removing apps silently fails. It may ask you to sign in to a Mi account and wait.',
  },
  {
    oem: 'oppo',
    heading: 'On an OPPO or realme phone',
    steps: [
      'Open Settings.',
      'Tap "About device", then "Version".',
      'Tap "Build number" seven times.',
      'Go back to Settings, then "Additional settings", then "Developer options".',
      'Turn on "USB debugging".',
      'Plug the phone into this computer with a USB cable.',
      'Tap "Allow" on the "Allow USB debugging?" prompt.',
    ],
    gotcha:
      'On ColorOS, also turn on "Disable permission monitoring" in Developer options if removals fail.',
  },
  {
    oem: 'realme',
    heading: 'On a realme phone',
    steps: [
      'Open Settings.',
      'Tap "About device", then "Version".',
      'Tap "Build number" seven times.',
      'Go back to Settings, then "Additional settings", then "Developer options".',
      'Turn on "USB debugging".',
      'Plug the phone into this computer with a USB cable.',
      'Tap "Allow" on the "Allow USB debugging?" prompt.',
    ],
  },
  {
    oem: 'oneplus',
    heading: 'On a OnePlus phone',
    steps: [
      'Open Settings.',
      'Tap "About device", then "Version".',
      'Tap "Build number" seven times.',
      'Go back to Settings, then "Additional settings", then "Developer options".',
      'Turn on "USB debugging".',
      'Plug the phone into this computer with a USB cable.',
      'Tap "Allow" on the "Allow USB debugging?" prompt.',
    ],
  },
  {
    oem: 'vivo',
    heading: 'On a vivo or iQOO phone',
    steps: [
      'Open Settings.',
      'Tap "About phone", then "Software version".',
      'Tap "Software version number" seven times.',
      'Go back to Settings, then "System management", then "Developer options".',
      'Turn on "USB debugging".',
      'Plug the phone into this computer with a USB cable.',
      'Tap "Allow" on the "Allow USB debugging?" prompt.',
    ],
    gotcha:
      'On Funtouch OS, also turn on "USB debugging (Security settings)" if removals fail.',
  },
  {
    oem: 'motorola',
    heading: 'On a Motorola phone',
    steps: [
      'Open Settings.',
      'Tap "About phone".',
      'Tap "Build number" seven times.',
      'Go back to Settings, then "System", then "Developer options".',
      'Turn on "USB debugging".',
      'Plug the phone into this computer with a USB cable.',
      'Tap "Allow" on the "Allow USB debugging?" prompt.',
    ],
  },
  {
    oem: 'honor',
    heading: 'On an Honor phone',
    steps: [
      'Open Settings.',
      'Tap "About phone".',
      'Tap "Build number" seven times.',
      'Go back to Settings, then "System & updates", then "Developer options".',
      'Turn on "USB debugging".',
      'Plug the phone into this computer with a USB cable.',
      'Tap "Allow" on the "Allow USB debugging?" prompt.',
    ],
  },
  {
    oem: 'google',
    heading: 'On a Pixel',
    steps: [
      'Open Settings.',
      'Tap "About phone".',
      'Tap "Build number" seven times.',
      'Go back to Settings, then "System", then "Developer options".',
      'Turn on "USB debugging".',
      'Plug the phone into this computer with a USB cable.',
      'Tap "Allow" on the "Allow USB debugging?" prompt.',
    ],
  },
  {
    oem: 'default',
    heading: 'On most Android phones',
    steps: GENERIC,
  },
];

/**
 * The guide for a manufacturer, falling back to the generic one. We fall back
 * rather than failing: a slightly wrong menu name is far better than no
 * instructions at all.
 */
export function guideFor(oem: string): DebuggingGuide {
  const found = GUIDES.find((guide) => guide.oem === oem);
  if (found) return found;
  const fallback = GUIDES.find((guide) => guide.oem === 'default');
  if (!fallback) throw new Error('The default debugging guide is missing from the build.');
  return fallback;
}
