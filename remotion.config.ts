import { Config } from '@remotion/cli/config';

Config.setVideoImageFormat('jpeg');
Config.setOverwriteOutput(true);

// Chromium flags are safe defaults for containers and NixOS FHS shells,
// where Chrome's sandbox and /dev/shm are often unavailable.
Config.setChromiumFlags({
  'no-sandbox': true,
  'disable-setuid-sandbox': true,
  'disable-dev-shm-usage': true,
});

// Optional: point Remotion at an existing Chrome/Chromium binary.
// Otherwise Remotion downloads and manages its own headless browser.
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE;
if (browserExecutable) {
  Config.setBrowserExecutable(browserExecutable);
}
