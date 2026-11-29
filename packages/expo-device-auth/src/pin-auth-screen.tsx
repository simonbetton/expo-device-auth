import React, { useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { StyleProp, TextStyle } from "react-native";

import type { DeviceAuthController } from "./device-auth-controller";
import { PinEntryScreen } from "./pin-entry-screen";
import type { PinEntrySlots, PinEntryStyles } from "./pin-entry-screen";
import type { AuthResult, PinLength } from "./types";

export interface PinAuthScreenProps {
  controller: DeviceAuthController;
  pinLength: PinLength;
  onResult: (result: AuthResult) => void | Promise<void>;
  mode?: "authenticate" | "reauthenticate";
  title?: string;
  onForgotPin?: () => void | Promise<void>;
  styles?: PinEntryStyles & {
    message?: StyleProp<TextStyle>;
  };
  slots?: PinEntrySlots;
}

const defaultAuthStyles = StyleSheet.create({
  container: {
    flex: 1,
  },
  message: {
    color: "#b42318",
    fontSize: 15,
    padding: 12,
    textAlign: "center",
  },
});

const controllerIds = new WeakMap<DeviceAuthController, number>();
let nextControllerId = 0;

const getControllerId = (controller: DeviceAuthController): number => {
  const existingId = controllerIds.get(controller);
  if (existingId !== undefined) {
    return existingId;
  }
  nextControllerId += 1;
  controllerIds.set(controller, nextControllerId);
  return nextControllerId;
};

const PinAuthSession = ({
  controller,
  pinLength,
  onResult,
  mode,
  title = "Enter PIN",
  onForgotPin,
  styles,
  slots,
}: PinAuthScreenProps & { mode: NonNullable<PinAuthScreenProps["mode"]> }) => {
  const [message, setMessage] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const entry = useRef<{
    attempt: AbortController | null;
    key: number;
    mounted: boolean;
  }>({ attempt: null, key: 0, mounted: false });

  useLayoutEffect(() => {
    const { current } = entry;
    current.mounted = true;
    return () => {
      current.mounted = false;
      const { attempt } = current;
      current.attempt = null;
      attempt?.abort();
    };
  }, []);

  const resetEntry = (nextMessage: string | null) => {
    entry.current.key += 1;
    setMessage(nextMessage);
    setResetKey(entry.current.key);
  };

  const submitPin = async (pin: string) => {
    const { current } = entry;
    if (!current.mounted || current.key !== resetKey || current.attempt) {
      return;
    }
    const attempt = new AbortController();
    current.attempt = attempt;
    const finish = (nextMessage: string | null) => {
      if (current.attempt === attempt) {
        current.attempt = null;
        resetEntry(nextMessage);
      }
    };

    let result: AuthResult;
    try {
      result =
        mode === "reauthenticate"
          ? await controller.reauthenticateWithPin(pin, attempt.signal)
          : await controller.authenticateWithPin(pin, attempt.signal);
    } catch {
      finish("Could not verify PIN. Try again.");
      return;
    }

    if (current.attempt !== attempt) {
      return;
    }
    if (result.status === "error" && result.error.code === "pin_mismatch") {
      finish("PIN does not match");
      return;
    }
    try {
      await onResult(result);
    } catch (error) {
      if (current.attempt === attempt) {
        current.attempt = null;
      }
      throw error;
    }
    finish(null);
  };

  const openRecovery = async () => {
    const { current } = entry;
    if (!current.mounted || current.key !== resetKey) {
      return;
    }
    const { attempt } = current;
    current.attempt = null;
    resetEntry(null);
    attempt?.abort();
    await onForgotPin?.();
  };

  return (
    <View style={defaultAuthStyles.container}>
      {message ? (
        <Text style={[defaultAuthStyles.message, styles?.message]}>
          {message}
        </Text>
      ) : null}
      <PinEntryScreen
        key={resetKey}
        pinLength={pinLength}
        title={title}
        onSubmit={submitPin}
        {...(onForgotPin === undefined ? {} : { onForgotPin: openRecovery })}
        {...(styles === undefined ? {} : { styles })}
        {...(slots === undefined ? {} : { slots })}
      />
    </View>
  );
};

export const PinAuthScreen = (props: PinAuthScreenProps) => {
  const mode = props.mode ?? "authenticate";
  return (
    <PinAuthSession
      key={`${getControllerId(props.controller)}-${mode}`}
      {...props}
      mode={mode}
    />
  );
};
