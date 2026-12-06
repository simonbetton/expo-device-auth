# expo-device-auth

Expo-first local device authentication for React Native apps.

- Biometric authentication through Expo LocalAuthentication.
- Package-owned PIN fallback with encrypted local storage.
- 4- or 6-digit PIN setup, auth, and change flows.
- Provider-owned modal prompt for sensitive reauthentication.
- Slot and style APIs for replacing default UI without requiring NativeWind or another styling library.

## Install

Build a local tarball of this pre-release from a clone of the repository using Node 26 and pnpm 12.27.0.

```sh
pnpm install --frozen-lockfile
pnpm --filter expo-device-auth pack --pack-destination "$PWD"
```

The tarball is `expo-device-auth-0.0.0.tgz` at the repository root. From your Expo SDK 58 app, install the Expo modules and the tarball.

```sh
pnpm exec expo install expo-local-authentication expo-secure-store
pnpm add "/absolute/path/to/expo-device-auth/expo-device-auth-0.0.0.tgz"
```

## Configure

Add the following plugin entry to your Expo config.

```json
{
  "expo": {
    "plugins": [
      [
        "expo-device-auth",
        {
          "faceIDPermission": "Use Face ID to unlock the app.",
          "configureAndroidBackup": true
        }
      ]
    ]
  }
}
```

If Expo added standalone `expo-local-authentication` or `expo-secure-store` plugin entries during installation, remove those entries and keep both packages installed. Set their Face ID and Android backup options on the `expo-device-auth` entry so Expo applies the options once.

Run `pnpm exec expo config --type introspect` to check the generated configuration. Create a development build with `pnpm exec expo run:ios` or `pnpm exec expo run:android` to include the native modules used for biometric prompts and PIN verification.

## Basic Usage

```tsx
import {
  DeviceAuthProvider,
  PinSetupScreen,
  useDeviceAuth,
} from "expo-device-auth";

const config = {
  pinLength: 4,
  session: {
    timeoutMs: 5 * 60 * 1000,
    persistAcrossRestarts: false,
  },
  biometrics: {
    defaultEnabled: false,
    androidSecurityLevel: "strong",
  },
} as const;

export function App() {
  return (
    <DeviceAuthProvider
      config={config}
      onForgotPin={() => {
        // Navigate to a host-owned recovery flow.
      }}
    >
      <Root />
    </DeviceAuthProvider>
  );
}

function SensitiveActionButton() {
  const deviceAuth = useDeviceAuth();

  async function confirm() {
    const result = await deviceAuth.reauthenticate({
      title: "Confirm transfer",
    });

    if (result.status === "success") {
      // Continue the sensitive action.
    }
  }

  return null;
}
```

## API

`DeviceAuthProvider`

- `config`: package configuration.
- `controller`: optional controller override for tests or advanced integrations.
- `onForgotPin`: optional callback; the Forgot PIN button is hidden unless provided.
- `lockOnBackground`: immediately locks when the app backgrounds.
- `pinStyles` and `pinSlots`: customize default PIN UI.

`useDeviceAuth()`

- `authenticate(options?)`: returns the current local session when valid; otherwise prompts.
- `reauthenticate(options?)`: always prompts, even during a valid local session.
- `setBiometricEnabled(enabled)`: manages biometric preference.
- `setupPin({ pin, confirmation })`
- `changePin({ pin, confirmation })`: requires a valid device-auth session and clears it on success.
- `authenticateWithPin(pin)`
- `reauthenticateWithPin(pin)`
- `authenticateWithBiometrics()`
- `resetDeviceAuth()`
- `lock()`
- `getState()`

Screens:

- `PinSetupScreen`
- `PinAuthScreen`
- `ChangePinScreen`
- `PinEntryScreen`

### Require fresh authentication for a PIN change

If your app requires a fresh prompt for each PIN change, call `reauthenticate()` and check its result before changing the PIN.

```tsx
import { useDeviceAuth } from "expo-device-auth";

export function useChangePin() {
  const deviceAuth = useDeviceAuth();

  return async (pin: string, confirmation: string) => {
    const auth = await deviceAuth.reauthenticate({
      title: "Confirm PIN change",
    });
    if (auth.status !== "success") {
      return auth;
    }

    return deviceAuth.changePin({ pin, confirmation });
  };
}
```

The example app uses `reauthenticateWithPin()` in `ChangePinScreen` to check the current PIN before asking for the new one.

## Security Model

The PIN is a local gate, not a server authorization mechanism. The raw PIN is never stored. The package stores a salted verifier in Expo SecureStore and applies configurable attempt lockouts.

The default iOS adapter stores PIN credentials and persisted sessions with device-only Keychain accessibility. After upgrading, a legacy persisted session requires a fresh local check. Existing PINs remain usable and their Keychain accessibility changes the next time the credential is written, including after a successful PIN check. Backups made before that write may still contain an eligible legacy Keychain record. [Expo SecureStore](https://docs.expo.dev/versions/v58.0.0/sdk/securestore/#securestorewhen_unlocked_this_device_only)

Forgot PIN recovery belongs to the host app. After the host verifies identity, call `resetDeviceAuth()` to clear local credentials and set up a new PIN.

## Changing PIN length

The configured `pinLength` applies when setting up or replacing a PIN. The built-in authentication prompt uses the enrolled PIN’s length. If an existing record predates length metadata, the prompt starts with the configured length and offers the other supported length.

For a custom change PIN route, read `getState()` before rendering `ChangePinScreen`. Pass `state.configuredPinLength` as `currentPinLength` and your new policy as `pinLength`. A numeric value sets the current-PIN keypad length. Pass `null` to let users choose their legacy length. Omit `currentPinLength` if your controller does not provide enrollment metadata and you want both steps to use `pinLength`.

## Testing

The package is built with TDD and has enforced Jest coverage thresholds:

```sh
pnpm --filter expo-device-auth test:coverage
```
