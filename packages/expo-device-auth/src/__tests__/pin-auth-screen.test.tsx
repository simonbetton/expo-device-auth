import { describe, expect, it } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import React from "react";
import { Text } from "react-native";

import {
  createDeviceAuthController,
  createMemoryDeviceAuthStorage,
} from "../device-auth-controller";
import { PinAuthScreen } from "../pin-auth-screen";
import { deferred, mockFn } from "../test-support/jest-mocks";
import type { AuthResult } from "../types";

const fixedRandomBytes = (length: number) =>
  Uint8Array.from({ length }, (_, index) => index + 1);

const enterPin = async (
  screen: Awaited<ReturnType<typeof render>>,
  pin: string
): Promise<void> => {
  for (const digit of pin) {
    // eslint-disable-next-line no-await-in-loop -- Each key press commits before entering the next digit.
    await act(async () => {
      await fireEvent.press(screen.getByText(digit));
      await Promise.resolve();
    });
  }
};

const mockPinCheck = () => {
  const pending = deferred<AuthResult>();
  return {
    check: mockFn<Promise<AuthResult>, [pin: string, signal?: AbortSignal]>(
      () => pending.promise
    ),
    finish: (result: AuthResult) => act(() => pending.resolve(result)),
  };
};

const pinSuccess = { method: "pin", status: "success" } as const;

describe("pinAuthScreen", () => {
  it("authenticates with PIN and reports the result", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        now: () => 0,
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });
    const onResult = mockFn();
    const screen = await render(
      <PinAuthScreen
        controller={controller}
        pinLength={4}
        onResult={onResult}
        title="Unlock"
      />
    );

    await enterPin(screen, "1234");

    await waitFor(() =>
      expect(onResult).toHaveBeenCalledWith({
        method: "pin",
        status: "success",
      })
    );
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it("reauthenticates with PIN and passes custom slots and styles to the entry UI", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        now: () => 0,
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });
    await controller.authenticateWithPin("1234");
    const onResult = mockFn();
    const screen = await render(
      <PinAuthScreen
        controller={controller}
        mode="reauthenticate"
        pinLength={4}
        onResult={onResult}
        styles={{ keyText: { color: "#111827" } }}
        slots={{
          Key: ({ label, onPress }) => (
            <Text onPress={onPress}>{`slot-${label}`}</Text>
          ),
        }}
      />
    );

    for (const digit of ["1", "2", "3", "4"]) {
      // eslint-disable-next-line no-await-in-loop -- Each key press commits before entering the next digit.
      await act(async () => {
        await fireEvent.press(screen.getByText(`slot-${digit}`));
        await Promise.resolve();
      });
    }

    await waitFor(() =>
      expect(onResult).toHaveBeenCalledWith({
        method: "pin",
        status: "success",
      })
    );
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it("shows a retryable error for a mismatched PIN", async () => {
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      {
        now: () => 0,
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });
    const screen = await render(
      <PinAuthScreen
        controller={controller}
        pinLength={4}
        onResult={mockFn()}
      />
    );

    await enterPin(screen, "0000");

    await waitFor(() =>
      expect(screen.getByText("PIN does not match")).toBeTruthy()
    );
    expect(screen.getByText("PIN does not match")).toBeTruthy();
  });

  it("reports lockout and only renders Forgot PIN when configured", async () => {
    const controller = createDeviceAuthController(
      {
        pinAttempts: { attemptsPerStep: 1, lockoutsMs: [30_000] },
        pinLength: 4,
      },
      {
        now: () => 0,
        randomBytes: fixedRandomBytes,
        storage: createMemoryDeviceAuthStorage(),
        verifierIterations: 10,
      }
    );
    await controller.setupPin({ confirmation: "1234", pin: "1234" });
    const onResult = mockFn();
    const onForgotPin = mockFn();
    const screen = await render(
      <PinAuthScreen
        controller={controller}
        pinLength={4}
        onResult={onResult}
        onForgotPin={onForgotPin}
      />
    );

    await fireEvent.press(screen.getByText("Forgot PIN"));
    expect(onForgotPin).toHaveBeenCalledTimes(1);

    await enterPin(screen, "0000");

    await waitFor(() =>
      expect(onResult).toHaveBeenCalledWith({ status: "locked", until: 30_000 })
    );
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it("aborts reauthentication on unmount", async () => {
    const pending = mockPinCheck();
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      { storage: createMemoryDeviceAuthStorage() }
    );
    controller.reauthenticateWithPin = pending.check;
    const onResult = mockFn();
    const screen = await render(
      <PinAuthScreen
        controller={controller}
        mode="reauthenticate"
        onResult={onResult}
        pinLength={4}
      />
    );
    await enterPin(screen, "1234");
    await waitFor(() => expect(pending.check).toHaveBeenCalledTimes(1));
    const [pin, signal] = pending.check.mock.calls[0] ?? [];
    expect(pin).toBe("1234");
    expect(signal?.aborted).toBe(false);

    await screen.unmount();

    expect(signal?.aborted).toBe(true);
    await pending.finish({ status: "cancelled" });
    expect(onResult).not.toHaveBeenCalled();
  });

  it("aborts before recovery and accepts a retry while the old check settles", async () => {
    const pending = mockPinCheck();
    const controller = createDeviceAuthController(
      { pinLength: 4 },
      { storage: createMemoryDeviceAuthStorage() }
    );
    controller.authenticateWithPin = pending.check;
    const onResult = mockFn();
    const onForgotPin = mockFn(() => {
      expect(pending.check.mock.calls[0]?.[1]?.aborted).toBe(true);
    });
    const screen = await render(
      <PinAuthScreen
        controller={controller}
        onForgotPin={onForgotPin}
        onResult={onResult}
        pinLength={4}
      />
    );

    await enterPin(screen, "1234");
    await waitFor(() => expect(pending.check).toHaveBeenCalledTimes(1));
    expect(pending.check.mock.calls[0]?.[1]?.aborted).toBe(false);
    await fireEvent.press(screen.getByText("Forgot PIN"));
    expect(onForgotPin).toHaveBeenCalledTimes(1);
    expect(onResult).not.toHaveBeenCalled();

    pending.check.mockResolvedValueOnce(pinSuccess);
    await enterPin(screen, "1234");
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(pinSuccess));
    await pending.finish({ status: "cancelled" });
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it.each(["controller", "mode"] as const)(
    "retires the active verification when the %s changes",
    async (changed) => {
      const pending = mockPinCheck();
      const controller = createDeviceAuthController(
        { pinLength: 4 },
        { storage: createMemoryDeviceAuthStorage() }
      );
      controller.authenticateWithPin = pending.check;
      const onResult = mockFn();
      const screen = await render(
        <PinAuthScreen
          controller={controller}
          onResult={onResult}
          pinLength={4}
        />
      );
      await enterPin(screen, "1234");
      await waitFor(() => expect(pending.check).toHaveBeenCalledTimes(1));

      const replacement =
        changed === "controller"
          ? createDeviceAuthController(
              { pinLength: 4 },
              { storage: createMemoryDeviceAuthStorage() }
            )
          : controller;
      const replacementCheck = mockFn<
        Promise<AuthResult>,
        [pin: string, signal?: AbortSignal]
      >().mockResolvedValue(pinSuccess);
      const mode = changed === "controller" ? "authenticate" : "reauthenticate";
      if (mode === "authenticate") {
        replacement.authenticateWithPin = replacementCheck;
      } else {
        replacement.reauthenticateWithPin = replacementCheck;
      }

      await screen.rerender(
        <PinAuthScreen
          controller={replacement}
          mode={mode}
          onResult={onResult}
          pinLength={4}
        />
      );

      expect(pending.check.mock.calls[0]?.[1]?.aborted).toBe(true);
      await enterPin(screen, "1234");
      await waitFor(() => expect(onResult).toHaveBeenCalledWith(pinSuccess));
      expect(replacementCheck.mock.calls[0]?.[1]?.aborted).toBe(false);
      await pending.finish(pinSuccess);
      expect(onResult).toHaveBeenCalledTimes(1);
    }
  );
});
