import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import type * as LocalAuthentication from "expo-local-authentication";
import type * as SecureStore from "expo-secure-store";
import React from "react";
import { Text } from "react-native";

import {
  createDeviceAuthController,
  createMemoryDeviceAuthStorage,
} from "../device-auth-controller";
import type { BiometricDriver } from "../device-auth-controller";
import { DeviceAuthProvider, useDeviceAuth } from "../device-auth-provider";
import type { DeviceAuthHandle } from "../device-auth-provider";
import { createPinVerifier } from "../pin-verifier";
import { deferred, mockFn } from "../test-support/jest-mocks";
import { AppStateMock } from "../test-support/react-native-mock";
import type { AuthResult, DeviceAuthConfig, PinLength } from "../types";

jest.mock<Partial<typeof SecureStore>>("expo-secure-store", () => ({
  deleteItemAsync: jest.fn<typeof SecureStore.deleteItemAsync>(),
  getItemAsync: jest.fn<typeof SecureStore.getItemAsync>(),
  setItemAsync: jest.fn<typeof SecureStore.setItemAsync>(),
}));

jest.mock<Partial<typeof LocalAuthentication>>(
  "expo-local-authentication",
  () => ({
    AuthenticationType: {
      FACIAL_RECOGNITION: 2,
      FINGERPRINT: 1,
      IRIS: 3,
    },
    authenticateAsync: jest.fn<typeof LocalAuthentication.authenticateAsync>(),
    hasHardwareAsync: jest.fn<typeof LocalAuthentication.hasHardwareAsync>(),
    isEnrolledAsync: jest.fn<typeof LocalAuthentication.isEnrolledAsync>(),
    supportedAuthenticationTypesAsync:
      jest.fn<typeof LocalAuthentication.supportedAuthenticationTypesAsync>(),
  })
);

const fixedRandomBytes = (length: number) =>
  Uint8Array.from({ length }, (_, index) => index + 1);

const Consumer = () => {
  const controller = useDeviceAuth();
  return <Text>{controller ? "controller-ready" : "missing-controller"}</Text>;
};

const pressAndFlushPinSubmit = async (
  screen: Awaited<ReturnType<typeof render>>,
  label: string
): Promise<void> => {
  await act(async () => {
    await fireEvent.press(screen.getByText(label));
    for (let step = 0; step < 10; step += 1) {
      // eslint-disable-next-line no-await-in-loop -- Each step advances the microtask queue.
      await Promise.resolve();
    }
  });
  await waitFor(() => expect(true).toBe(true));
};

const enterPin = async (
  screen: Awaited<ReturnType<typeof render>>,
  pin: string
): Promise<void> => {
  for (const digit of pin) {
    // eslint-disable-next-line no-await-in-loop -- Each key press commits before entering the next digit.
    await pressAndFlushPinSubmit(screen, digit);
  }
};

const enrolledBiometrics = ({
  success,
}: {
  success: boolean;
}): BiometricDriver & {
  authenticateCalls: {
    androidSecurityLevel: "strong" | "weak";
    disableDeviceFallback: true;
  }[];
} => {
  const authenticateCalls: {
    androidSecurityLevel: "strong" | "weak";
    disableDeviceFallback: true;
  }[] = [];

  return {
    authenticate(options) {
      authenticateCalls.push(options);
      return Promise.resolve(
        success ? { success: true } : { error: "user_cancel", success: false }
      );
    },
    authenticateCalls,
    getAvailability() {
      return Promise.resolve({
        enrolled: true,
        hardwareSupported: true,
        reason: "available",
        supportedTypes: ["face"],
      });
    },
  };
};

describe("deviceAuthProvider", () => {
  beforeEach(() => {
    AppStateMock.reset();
  });

  it("provides the controller through useDeviceAuth", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      { storage: createMemoryDeviceAuthStorage() }
    );

    const screen = await render(
      <DeviceAuthProvider controller={controller}>
        <Consumer />
      </DeviceAuthProvider>
    );

    expect(screen.getByText("controller-ready")).toBeTruthy();
  });

  it("fails clearly when useDeviceAuth is used outside the provider", async () => {
    await expect(render(<Consumer />)).rejects.toThrow(
      "useDeviceAuth must be used within DeviceAuthProvider"
    );
  });

  it("reauthenticates with biometrics even when the local session is already valid", async () => {
    const biometrics = enrolledBiometrics({ success: true });
    const controller = createDeviceAuthController(
      { biometrics: { defaultEnabled: true }, pinLength: 4 },
      {
        biometrics,
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });
    await controller.authenticateWithPin("1234");

    const ref = React.createRef<DeviceAuthHandle>();
    await render(
      <DeviceAuthProvider ref={ref} controller={controller}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );

    await expect(ref.current?.reauthenticate()).resolves.toStrictEqual({
      method: "biometric",
      status: "success",
    });
    expect(biometrics.authenticateCalls).toHaveLength(1);
  });

  it("returns no-pin and session shortcut results from authenticate", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    const ref = React.createRef<DeviceAuthHandle>();
    await render(
      <DeviceAuthProvider ref={ref} controller={controller}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );

    await expect(ref.current?.authenticate()).resolves.toMatchObject({
      error: { code: "no_pin" },
      status: "error",
    });

    await controller.setupPin({ confirmation: "1234", pin: "1234" });
    await controller.authenticateWithPin("1234");

    await expect(ref.current?.authenticate()).resolves.toStrictEqual({
      method: "session",
      status: "success",
    });
  });

  it("returns no-pin from reauthenticate before setup", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    const ref = React.createRef<DeviceAuthHandle>();
    await render(
      <DeviceAuthProvider ref={ref} controller={controller}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );

    await expect(ref.current?.reauthenticate()).resolves.toMatchObject({
      error: { code: "no_pin" },
      status: "error",
    });
  });

  it("can create its controller from provider config and injected adapters", async () => {
    const ref = React.createRef<DeviceAuthHandle>();
    await render(
      <DeviceAuthProvider
        ref={ref}
        config={{ pinLength: 4 }}
        storage={createMemoryDeviceAuthStorage()}
        randomBytes={fixedRandomBytes}
        verifierIterations={10}
      >
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );

    await expect(
      ref.current?.setupPin({ confirmation: "1234", pin: "1234" })
    ).resolves.toStrictEqual({ status: "success" });
    await expect(ref.current?.getState()).resolves.toMatchObject({
      needsSetup: false,
    });
  });

  it("exposes controller methods through the provider handle", async () => {
    const biometrics = enrolledBiometrics({ success: true });
    const controller = createDeviceAuthController(
      { biometrics: { defaultEnabled: true }, pinLength: 4 },
      {
        biometrics,
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    const ref = React.createRef<DeviceAuthHandle>();
    await render(
      <DeviceAuthProvider ref={ref} controller={controller}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );

    await ref.current?.setupPin({ confirmation: "1234", pin: "1234" });
    const authenticateWithPinResult =
      await ref.current?.authenticateWithPin("1234");
    const authenticateWithBiometricsResult =
      await ref.current?.authenticateWithBiometrics();
    const reauthenticateWithBiometricsResult =
      await ref.current?.reauthenticateWithBiometrics();
    const reauthenticateWithPinResult =
      await ref.current?.reauthenticateWithPin("1234");
    const disableBiometricsResult =
      await ref.current?.setBiometricEnabled(false);
    await ref.current?.lock();
    const lockedState = await ref.current?.getState();
    await ref.current?.resetDeviceAuth();
    const resetState = await ref.current?.getState();

    expect({
      authenticateWithBiometricsResult,
      authenticateWithPinResult,
      disableBiometricsResult,
      isLockedSessionValid: lockedState?.isSessionValid,
      isResetNeedingSetup: resetState?.needsSetup,
      reauthenticateWithBiometricsResult,
      reauthenticateWithPinResult,
    }).toStrictEqual({
      authenticateWithBiometricsResult: {
        method: "biometric",
        status: "success",
      },
      authenticateWithPinResult: {
        method: "pin",
        status: "success",
      },
      disableBiometricsResult: {
        status: "success",
      },
      isLockedSessionValid: false,
      isResetNeedingSetup: true,
      reauthenticateWithBiometricsResult: {
        method: "biometric",
        status: "success",
      },
      reauthenticateWithPinResult: {
        method: "pin",
        status: "success",
      },
    });
  });

  it("prompts for PIN during authenticate when no valid local session exists", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });

    const ref = React.createRef<DeviceAuthHandle>();
    const screen = await render(
      <DeviceAuthProvider ref={ref} controller={controller} pinLength={4}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );

    const result = ref.current?.authenticate();
    await waitFor(() => expect(screen.getByText("Enter PIN")).toBeTruthy());
    await enterPin(screen, "1234");

    let resolvedResult: unknown;
    await act(async () => {
      resolvedResult = await result;
    });
    expect(resolvedResult).toStrictEqual({
      method: "pin",
      status: "success",
    });
  });

  it("prompts for PIN when Promise.withResolvers is unavailable", async () => {
    const promiseConstructor = Promise as typeof Promise & {
      withResolvers?: unknown;
    };
    const originalWithResolvers = promiseConstructor.withResolvers;
    Object.defineProperty(Promise, "withResolvers", {
      configurable: true,
      value: undefined,
    });

    try {
      const controller = createDeviceAuthController(
        { pinLength: 4 },
        {
          randomBytes: fixedRandomBytes,
          storage: createMemoryDeviceAuthStorage(),
          verifierIterations: 10,
        }
      );
      await controller.setupPin({ confirmation: "1234", pin: "1234" });

      const ref = React.createRef<DeviceAuthHandle>();
      const screen = await render(
        <DeviceAuthProvider ref={ref} controller={controller} pinLength={4}>
          <Text>Ready</Text>
        </DeviceAuthProvider>
      );

      const result = ref.current?.authenticate();
      await waitFor(() => expect(screen.getByText("Enter PIN")).toBeTruthy());
      await enterPin(screen, "1234");

      let resolvedResult: unknown;
      await act(async () => {
        resolvedResult = await result;
      });
      expect(resolvedResult).toStrictEqual({
        method: "pin",
        status: "success",
      });
    } finally {
      Object.defineProperty(Promise, "withResolvers", {
        configurable: true,
        value: originalWithResolvers,
      });
    }
    expect(promiseConstructor.withResolvers).toBe(originalWithResolvers);
  });

  it("passes provider PIN slots into the owned modal", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });

    const ref = React.createRef<DeviceAuthHandle>();
    const screen = await render(
      <DeviceAuthProvider
        ref={ref}
        controller={controller}
        pinLength={4}
        pinSlots={{
          Key: ({ label, onPress }) => (
            <Text onPress={onPress}>{`slot-${label}`}</Text>
          ),
        }}
        pinStyles={{ keyText: { color: "#111827" } }}
      >
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );

    const result = ref.current?.authenticate();
    await waitFor(() => expect(screen.getByText("slot-1")).toBeTruthy());
    for (const digit of ["1", "2", "3", "4"]) {
      // eslint-disable-next-line no-await-in-loop -- Each key press commits before entering the next digit.
      await pressAndFlushPinSubmit(screen, `slot-${digit}`);
    }

    let resolvedResult: unknown;
    await act(async () => {
      resolvedResult = await result;
    });
    expect(resolvedResult).toStrictEqual({
      method: "pin",
      status: "success",
    });
  });

  it("falls back to the provider-owned PIN modal when biometrics are cancelled", async () => {
    const controller = createDeviceAuthController(
      { biometrics: { defaultEnabled: true }, pinLength: 4 },
      {
        biometrics: enrolledBiometrics({ success: false }),
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });

    const ref = React.createRef<DeviceAuthHandle>();
    const screen = await render(
      <DeviceAuthProvider
        ref={ref}
        controller={controller}
        onForgotPin={mockFn()}
        pinLength={4}
      >
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );

    const result = ref.current?.reauthenticate({
      message: "Fresh authentication is required.",
      title: "Confirm transfer",
    });

    await waitFor(() =>
      expect(screen.getByText("Confirm transfer")).toBeTruthy()
    );
    expect(screen.getByText("Fresh authentication is required.")).toBeTruthy();
    await enterPin(screen, "1234");

    let resolvedResult: unknown;
    await act(async () => {
      resolvedResult = await result;
    });
    expect(resolvedResult).toStrictEqual({
      method: "pin",
      status: "success",
    });
  });

  it("keeps the PIN modal open after mismatch and resolves cancellation", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });

    const ref = React.createRef<DeviceAuthHandle>();
    const screen = await render(
      <DeviceAuthProvider ref={ref} controller={controller} pinLength={4}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );

    const result = ref.current?.reauthenticate();
    await waitFor(() => expect(screen.getByText("Enter PIN")).toBeTruthy());
    await enterPin(screen, "0000");

    await waitFor(() =>
      expect(screen.getByText("PIN does not match")).toBeTruthy()
    );
    await fireEvent.press(screen.getByText("Cancel"));

    await expect(result).resolves.toStrictEqual({ status: "cancelled" });
  });

  it("locks the local session when the app backgrounds if configured", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4, session: { timeoutMs: "infinite" } },
      {
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });
    await controller.authenticateWithPin("1234");

    await render(
      <DeviceAuthProvider controller={controller} lockOnBackground>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );

    AppStateMock.emit("background");

    await waitFor(async () => {
      const state = await controller.getState();
      expect(state.isSessionValid).toBe(false);
    });
    await expect(controller.getState()).resolves.toMatchObject({
      isSessionValid: false,
    });
  });

  it("settles an overlapping request without replacing the original prompt", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });
    const ref = React.createRef<DeviceAuthHandle>();
    const screen = await render(
      <DeviceAuthProvider ref={ref} controller={controller}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );
    const original = ref.current?.authenticate({ title: "First prompt" });
    await waitFor(() => expect(screen.getByText("First prompt")).toBeTruthy());

    const overlapping = ref.current?.reauthenticate({ title: "Second prompt" });
    // Drain the deferred storage reads before closing the visible modal.
    await act(async () => {
      await controller.getState();
    });
    expect(screen.queryByText("Second prompt")).toBeNull();
    await fireEvent.press(screen.getByText("Cancel"));
    await expect(original).resolves.toStrictEqual({ status: "cancelled" });
    await expect(overlapping).resolves.toStrictEqual({ status: "cancelled" });
  });

  it("settles the modal before invoking Forgot PIN recovery", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });
    const ref = React.createRef<DeviceAuthHandle>();
    const onForgotPin = mockFn();
    const screen = await render(
      <DeviceAuthProvider
        ref={ref}
        controller={controller}
        onForgotPin={onForgotPin}
      >
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );
    const pending = ref.current?.authenticate();
    await waitFor(() => expect(screen.getByText("Forgot PIN")).toBeTruthy());
    await fireEvent.press(screen.getByText("Forgot PIN"));

    expect(onForgotPin).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Enter PIN")).toBeNull();
    await expect(pending).resolves.toStrictEqual({ status: "cancelled" });
  });

  it("settles the open prompt and retires the handle on provider unmount", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });
    const ref = React.createRef<DeviceAuthHandle>();
    const screen = await render(
      <DeviceAuthProvider ref={ref} controller={controller}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );
    const { current: handle } = ref;
    const pending = handle?.authenticate();
    await waitFor(() => expect(screen.getByText("Enter PIN")).toBeTruthy());
    await screen.unmount();

    await expect(pending).resolves.toStrictEqual({ status: "cancelled" });
    await expect(handle?.authenticate()).resolves.toStrictEqual({
      status: "cancelled",
    });
  });

  it("cancels a PIN check in progress without reopening a session", async () => {
    const started = deferred<undefined>();
    const resume = deferred<undefined>();
    let checking = false;
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        pinHashDriver: {
          async pbkdf2Sha256({ hashBytes }) {
            if (checking) {
              started.resolve(undefined);
              await resume.promise;
            }
            return new Uint8Array(hashBytes);
          },
        },
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });
    checking = true;
    const checkPin = jest.spyOn(controller, "authenticateWithPin");
    const ref = React.createRef<DeviceAuthHandle>();
    const screen = await render(
      <DeviceAuthProvider ref={ref} controller={controller}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );
    const pending = ref.current?.authenticate();
    await waitFor(() => expect(screen.getByText("Enter PIN")).toBeTruthy());
    await enterPin(screen, "1234");
    await started.promise;
    await fireEvent.press(screen.getByText("Cancel"));
    await expect(pending).resolves.toStrictEqual({ status: "cancelled" });

    resume.resolve(undefined);
    await act(async () => {
      await checkPin.mock.results[0]?.value;
    });
    await expect(controller.getState()).resolves.toMatchObject({
      isSessionValid: false,
    });
  });

  it("rejects a failed PIN storage operation and permits a later prompt", async () => {
    const storage = createMemoryDeviceAuthStorage();
    const { setItem } = storage;
    let fail = false;
    storage.setItem = (key, value) =>
      fail ? Promise.reject(new Error("storage failed")) : setItem(key, value);
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        randomBytes: fixedRandomBytes,
        storage,
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });
    const ref = React.createRef<DeviceAuthHandle>();
    const screen = await render(
      <DeviceAuthProvider ref={ref} controller={controller}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );
    fail = true;
    const first = ref.current?.authenticate();
    await Promise.all([
      expect(first).rejects.toThrow("storage failed"),
      (async () => {
        await waitFor(() => expect(screen.getByText("Enter PIN")).toBeTruthy());
        await enterPin(screen, "1234");
      })(),
    ]);

    fail = false;
    const retry = ref.current?.authenticate();
    await waitFor(() => expect(screen.getByText("Enter PIN")).toBeTruthy());
    await enterPin(screen, "1234");
    await expect(retry).resolves.toStrictEqual({
      method: "pin",
      status: "success",
    });
  });

  it.each([
    { enrolledLength: 4, oldPin: "1234", targetLength: 6 },
    { enrolledLength: 6, oldPin: "123456", targetLength: 4 },
  ] satisfies {
    enrolledLength: PinLength;
    oldPin: string;
    targetLength: PinLength;
  }[])(
    "uses the enrolled $enrolledLength-digit PIN length instead of the prompt fallback",
    async ({ enrolledLength, oldPin, targetLength }) => {
      const options = {
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      };
      const enrolled = createDeviceAuthController(
        { pinLength: enrolledLength },
        options
      );
      await enrolled.setupPin({ confirmation: oldPin, pin: oldPin });
      const config = { pinLength: targetLength };
      const controller = createDeviceAuthController(config, options);
      const ref = React.createRef<DeviceAuthHandle>();
      const screen = await render(
        <DeviceAuthProvider
          controller={controller}
          ref={ref}
          {...(targetLength === 4 ? {} : { config })}
        >
          <Text>Ready</Text>
        </DeviceAuthProvider>
      );
      const pending = ref.current?.authenticate();
      await screen.findByText("Enter PIN");

      expect(screen.getAllByLabelText("Empty digit")).toHaveLength(
        enrolledLength
      );
      expect(screen.queryByText(/Use a .*digit PIN/u)).toBeNull();
      await enterPin(screen, oldPin);
      await expect(pending).resolves.toStrictEqual({
        method: "pin",
        status: "success",
      });
    }
  );

  it("lets legacy PIN users change length, clears partial input, and keeps the selection on retry", async () => {
    const storage = createMemoryDeviceAuthStorage();
    const verifier = await createPinVerifier("123456", {
      iterations: 10,
      randomBytes: fixedRandomBytes,
    });
    await storage.setItem(
      "expo-device-auth.default.credential",
      JSON.stringify({
        biometricPreferenceEnabled: false,
        failedAttempts: 0,
        lockoutLevel: 0,
        verifier,
        version: 1,
      })
    );
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      { storage }
    );
    const ref = React.createRef<DeviceAuthHandle>();
    const screen = await render(
      <DeviceAuthProvider controller={controller} ref={ref}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );

    const pending = ref.current?.authenticate();
    await screen.findByText("Use a 6-digit PIN");
    await enterPin(screen, "12");
    await fireEvent.press(screen.getByText("Use a 6-digit PIN"));
    expect(screen.getAllByLabelText("Empty digit")).toHaveLength(6);
    await enterPin(screen, "043210");
    await screen.findByText("PIN does not match");
    expect(screen.getByText("Use a 4-digit PIN")).toBeTruthy();
    await enterPin(screen, "123456");
    await expect(pending).resolves.toStrictEqual({
      method: "pin",
      status: "success",
    });
  });

  it("keeps the configured prompt fallback for a controller that omits length metadata", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 6 },
      {
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "123456", pin: "123456" });
    jest.spyOn(controller, "getState").mockResolvedValue({
      biometricAvailability: {
        enrolled: false,
        hardwareSupported: false,
        reason: "hardware_unavailable",
        supportedTypes: [],
      },
      biometricPreferenceEnabled: false,
      effectiveBiometricEnabled: false,
      isSessionValid: false,
      needsSetup: false,
    });
    const ref = React.createRef<DeviceAuthHandle>();
    const screen = await render(
      <DeviceAuthProvider controller={controller} pinLength={6} ref={ref}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );

    const pending = ref.current?.authenticate();
    await screen.findByText("Enter PIN");
    expect(screen.queryByText(/Use a .*digit PIN/u)).toBeNull();
    await enterPin(screen, "123456");
    await expect(pending).resolves.toStrictEqual({
      method: "pin",
      status: "success",
    });
  });

  it("preserves an active prompt and memory session across equivalent configs", async () => {
    const ref = React.createRef<DeviceAuthHandle>();
    const options = {
      biometrics: enrolledBiometrics({ success: true }),
      randomBytes: fixedRandomBytes,
      storage: createMemoryDeviceAuthStorage(),
      verifierIterations: 10,
    };
    const provider = (config: DeviceAuthConfig) => (
      <DeviceAuthProvider {...options} config={config} ref={ref}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );
    const screen = await render(provider({ pinLength: 4 }));
    await ref.current?.setupPin({ confirmation: "1234", pin: "1234" });
    const pending = ref.current?.authenticate();
    await waitFor(() => expect(screen.getByText("Enter PIN")).toBeTruthy());

    await screen.rerender(
      provider({
        biometrics: {
          androidSecurityLevel: "strong",
          defaultEnabled: false,
          requireAuthToDisable: false,
        },
        pinAttempts: {
          attemptsPerStep: 5,
          lockoutsMs: [30_000, 300_000, 900_000],
        },
        pinLength: 4,
        scopeKey: "default",
        session: { persistAcrossRestarts: false, timeoutMs: 300_000 },
      })
    );

    await enterPin(screen, "1234");
    await expect(pending).resolves.toStrictEqual({
      method: "pin",
      status: "success",
    });

    await screen.rerender(provider({ pinLength: 4 }));
    await expect(ref.current?.authenticate()).resolves.toStrictEqual({
      method: "session",
      status: "success",
    });
  });

  it("replaces the controller when the lockout schedule order changes", async () => {
    const ref = React.createRef<DeviceAuthHandle>();
    const options = {
      biometrics: enrolledBiometrics({ success: true }),
      randomBytes: fixedRandomBytes,
      storage: createMemoryDeviceAuthStorage(),
      verifierIterations: 10,
    };
    const provider = (lockoutsMs: number[]) => (
      <DeviceAuthProvider
        {...options}
        config={{ pinAttempts: { lockoutsMs }, pinLength: 4 }}
        ref={ref}
      >
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );
    const screen = await render(provider([1000, 2000]));
    await ref.current?.setupPin({ confirmation: "1234", pin: "1234" });
    const pending = ref.current?.authenticate();
    await waitFor(() => expect(screen.getByText("Enter PIN")).toBeTruthy());

    await screen.rerender(provider([2000, 1000]));

    await expect(pending).resolves.toStrictEqual({ status: "cancelled" });
    expect(screen.queryByText("Enter PIN")).toBeNull();
  });

  it("cancels a prompt from the old controller and locks the replacement on background", async () => {
    const options = {
      randomBytes: fixedRandomBytes,
      storage: createMemoryDeviceAuthStorage(),
      verifierIterations: 10,
    };
    const first = createDeviceAuthController(
      { pinLength: 4, scopeKey: "first" },
      options
    );
    const second = createDeviceAuthController(
      { pinLength: 4, scopeKey: "second" },
      options
    );
    await first.setupPin({ confirmation: "1234", pin: "1234" });
    await second.setupPin({ confirmation: "1234", pin: "1234" });
    await second.authenticateWithPin("1234");
    const ref = React.createRef<DeviceAuthHandle>();
    const screen = await render(
      <DeviceAuthProvider ref={ref} controller={first}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );
    const pending = ref.current?.authenticate();
    await waitFor(() => expect(screen.getByText("Enter PIN")).toBeTruthy());
    await screen.rerender(
      <DeviceAuthProvider ref={ref} controller={second} lockOnBackground>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );

    expect(screen.queryByText("Enter PIN")).toBeNull();
    await expect(pending).resolves.toStrictEqual({ status: "cancelled" });
    AppStateMock.emit("inactive");
    await expect(second.getState()).resolves.toMatchObject({
      isSessionValid: true,
    });
    AppStateMock.emit("background");
    await expect(second.getState()).resolves.toMatchObject({
      isSessionValid: false,
    });
  });

  it("retires handles across controller switches and reuse", async () => {
    const options = {
      randomBytes: fixedRandomBytes,
      storage: createMemoryDeviceAuthStorage(),
      verifierIterations: 10,
    };
    const first = createDeviceAuthController(
      { pinLength: 4, scopeKey: "first" },
      options
    );
    const second = createDeviceAuthController(
      { pinLength: 4, scopeKey: "second" },
      options
    );
    await first.setupPin({ confirmation: "1234", pin: "1234" });
    await second.setupPin({ confirmation: "1234", pin: "1234" });
    const ref = React.createRef<DeviceAuthHandle>();
    const provider = (controller: typeof first) => (
      <DeviceAuthProvider controller={controller} ref={ref}>
        <Text>Ready</Text>
      </DeviceAuthProvider>
    );
    const screen = await render(provider(first));
    const { current: retired } = ref;
    await screen.rerender(provider(second));

    const { current: secondHandle } = ref;
    const secondPrompt = secondHandle?.authenticate({ title: "Second PIN" });
    await screen.findByText("Second PIN");
    await expect(retired?.authenticate()).resolves.toStrictEqual({
      status: "cancelled",
    });
    await expect(retired?.lock()).rejects.toThrow(
      "DeviceAuthProvider handle is no longer active"
    );
    await enterPin(screen, "1234");
    const secondResult = await secondPrompt;

    await screen.rerender(provider(first));
    const firstPrompt = ref.current?.reauthenticate({ title: "First PIN" });
    await screen.findByText("First PIN");
    await expect(retired?.reauthenticate()).resolves.toStrictEqual({
      status: "cancelled",
    });
    await expect(retired?.resetDeviceAuth()).rejects.toThrow(
      "DeviceAuthProvider handle is no longer active"
    );
    await enterPin(screen, "1234");
    const firstResult = await firstPrompt;
    expect({ firstResult, secondResult }).toStrictEqual({
      firstResult: { method: "pin", status: "success" },
      secondResult: { method: "pin", status: "success" },
    });
  });

  it("accepts authentication from a mounting consumer in Strict Mode", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });
    await controller.authenticateWithPin("1234");
    const results: Promise<AuthResult>[] = [];
    const MountAuthentication = () => {
      const { authenticate } = useDeviceAuth();
      React.useLayoutEffect(() => {
        results.push(authenticate());
      }, [authenticate]);
      return null;
    };

    await render(
      <React.StrictMode>
        <DeviceAuthProvider controller={controller}>
          <MountAuthentication />
        </DeviceAuthProvider>
      </React.StrictMode>
    );

    expect(results).toHaveLength(2);
    await expect(results[0]).resolves.toStrictEqual({ status: "cancelled" });
    await expect(results[1]).resolves.toStrictEqual({
      method: "session",
      status: "success",
    });
  });

  it("requires config when a controller is not provided", async () => {
    await expect(
      render(
        <DeviceAuthProvider>
          <Text>Ready</Text>
        </DeviceAuthProvider>
      )
    ).rejects.toThrow(
      "DeviceAuthProvider requires config when controller is not provided"
    );
  });
});
