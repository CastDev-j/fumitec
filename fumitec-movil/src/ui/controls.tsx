import { useEffect, useState } from 'react';
import {
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  View,
  StyleProp,
  ViewStyle,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { C, W, EM, RD } from './theme';

type IconName = keyof typeof FontAwesome6.glyphMap;

export function Icon({
  name,
  size = 14,
  color = W.w36,
}: {
  name: IconName;
  size?: number;
  color?: string;
}) {
  return <FontAwesome6 name={name} size={size} color={color} style={styles.iconFix} />;
}

/* Icono giratorio para estados de carga (scan, etc.) */
export function Spinner({ size = 14, color = W.w62 }: { size?: number; color?: string }) {
  const [anim] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(anim, {
        toValue: 1,
        duration: 900,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    );
    loop.start();
    return () => loop.stop();
  }, [anim]);
  const rot = anim.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  return (
    <Animated.View
      style={{
        width: size,
        height: size,
        alignItems: 'center',
        justifyContent: 'center',
        transform: [{ rotate: rot }],
      }}
    >
      <Icon name="rotate" size={size} color={color} />
    </Animated.View>
  );
}

/* Boton plano estilo .btn */
export function Btn({
  label,
  icon,
  variant = 'default',
  disabled,
  onPress,
  small,
  style,
}: {
  label: string;
  icon?: IconName;
  variant?: 'default' | 'primary' | 'danger' | 'emergency';
  disabled?: boolean;
  onPress?: () => void;
  small?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const fg =
    variant === 'primary'
      ? C.bg
      : variant === 'danger'
        ? C.redText
        : variant === 'emergency'
          ? C.white
          : C.white;
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.btn,
        style,
        small && styles.btnSmall,
        variant === 'primary' && styles.btnPrimary,
        variant === 'danger' && styles.btnDanger,
        variant === 'emergency' && styles.btnEmergency,
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      {icon ? <Icon name={icon} size={small ? 13 : 14} color={fg} /> : null}
      <Text style={[styles.btnText, small && styles.btnTextSmall, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

/* Boton icono que cierra/elimina (.icon-btn) */
export function IconBtn({
  name,
  size = 14,
  disabled,
  onPress,
}: {
  name: IconName;
  size?: number;
  disabled?: boolean;
  onPress?: () => void;
}) {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        styles.iconBtn,
        disabled && styles.disabled,
        pressed && styles.btnDangerPressed,
      ]}
    >
      <Icon name={name} size={size} color={W.w62} />
    </Pressable>
  );
}

/* Stepper -/+ */
export function Stepper({
  name,
  disabled,
  onPress,
}: {
  name: 'minus' | 'plus';
  disabled?: boolean;
  onPress?: () => void;
}) {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        styles.stepper,
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <Icon name={name} size={13} color={disabled ? W.w30 : W.w62} />
    </Pressable>
  );
}

/* Chip de presets */
export function Chip({
  label,
  active,
  disabled,
  onPress,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onPress?: () => void;
}) {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      hitSlop={3}
      style={({ pressed }) => [
        styles.chip,
        active && styles.chipOn,
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <Text style={[styles.chipText, active && styles.chipTextOn]}>{label}</Text>
    </Pressable>
  );
}

/* Pastilla de dia L M X J V S D */
export function Pill({
  label,
  on,
  onPress,
}: {
  label: string;
  on: boolean;
  onPress?: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={3}
      style={({ pressed }) => [styles.pill, on && styles.pillOn, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityState={{ checked: on }}
    >
      <Text style={[styles.pillText, on && styles.pillTextOn]}>{label}</Text>
    </Pressable>
  );
}

/* Interruptor estilo .toggle */
export function Toggle({
  on,
  disabled,
  onPress,
}: {
  on: boolean;
  disabled?: boolean;
  onPress?: () => void;
}) {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.toggle,
        on && styles.toggleOn,
        disabled && styles.disabled,
        pressed && styles.togglePressed,
      ]}
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
    >
      <View style={[styles.toggleKnob, on && styles.toggleKnobOn]} />
    </Pressable>
  );
}

/* Campo de entrada estilo .field */
export function Field(props: TextInputProps) {
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      {...props}
      placeholderTextColor={W.w36}
      onFocus={(e) => {
        setFocused(true);
        props.onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        props.onBlur?.(e);
      }}
      style={[styles.field, props.style, focused && styles.fieldFocus]}
    />
  );
}

/* Punto de estado */
export function Dot({ on, danger }: { on: boolean; danger?: boolean }) {
  return (
    <View
      style={[styles.dot, danger ? styles.dotDanger : on ? styles.dotOn : styles.dotOff]}
    />
  );
}

/* Fila de estado con icono, punto y etiqueta */
export function StatusItem({
  icon,
  label,
  word,
  tone,
}: {
  icon: IconName;
  label: string;
  word: string;
  tone: 'ok' | 'warn' | 'bad' | 'idle';
}) {
  const color =
    tone === 'ok'
      ? C.emerald
      : tone === 'warn'
        ? C.amber
        : tone === 'bad'
          ? '#f87171'
          : W.w46;
  return (
    <View style={styles.statusItem}>
      <Icon name={icon} size={14} color={W.w36} />
      <View
        style={[
          styles.dot,
          tone === 'ok'
            ? styles.dotOn
            : tone === 'warn'
              ? styles.dotWarn
              : tone === 'bad'
                ? styles.dotDanger
                : styles.dotOff,
        ]}
      />
      <Text style={styles.statusLabel}>{label}</Text>
      <Text style={[styles.statusWord, { color }]}>{word}</Text>
    </View>
  );
}

/* Barras de senal */
export function SignalBars({ rssi, on }: { rssi: number; on: boolean }) {
  const pct = rssiPct(rssi);
  const color = !on ? W.w15 : pct >= 70 ? C.emerald : pct >= 40 ? C.amber : C.redHover;
  const heights = [6, 9, 12, 15];
  return (
    <View style={styles.bars}>
      {heights.map((h, i) => (
        <View
          key={i}
          style={[
            styles.bar,
            { height: h },
            { backgroundColor: pct - 6 > i * 25 ? color : W.w15 },
          ]}
        />
      ))}
    </View>
  );
}

/* Capitulo numerado estilo web */
export function Chapter({ index, title, children }: { index: string; title: string; children: React.ReactNode }) {
  return (
    <View style={styles.chapter}>
      <View style={styles.chapterHead}>
        <Text style={styles.chapterIndex}>{index}</Text>
        <Text style={styles.chapterTitle}>{title}</Text>
      </View>
      <View style={styles.chapterBody}>{children}</View>
    </View>
  );
}

function rssiPct(rssi: number): number {
  if (rssi <= -100) return 6;
  if (rssi >= -30) return 100;
  return Math.round(((rssi + 100) / 70) * 100);
}

const styles = StyleSheet.create({
  iconFix: { marginTop: -1 },
  /* .btn */
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 40,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: W.w12,
    borderRadius: 6,
    backgroundColor: 'transparent',
  },
  btnSmall: {
    height: 34,
    paddingHorizontal: 12,
  },
  btnPrimary: {
    backgroundColor: C.white,
    borderColor: 'transparent',
  },
  btnDanger: {
    borderColor: RD.border,
  },
  btnEmergency: {
    backgroundColor: C.red,
    borderColor: C.red,
  },
  btnText: {
    fontSize: 14,
    fontWeight: '500',
    color: C.white,
  },
  btnTextSmall: {
    fontSize: 13,
  },
  btnDangerPressed: {
    backgroundColor: RD.bg,
  },
  pressed: {
    backgroundColor: W.w10,
  },
  disabled: {
    opacity: 0.4,
  },
  /* .icon-btn */
  iconBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: W.w12,
    borderRadius: 6,
    backgroundColor: 'transparent',
  },
  /* .stepper */
  stepper: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: W.w12,
    borderRadius: 6,
    backgroundColor: 'transparent',
  },
  /* .chip */
  chip: {
    height: 34,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: W.w12,
    borderRadius: 6,
    backgroundColor: 'transparent',
  },
  chipOn: {
    borderColor: EM.border,
  },
  chipText: {
    color: W.w62,
    fontSize: 13,
  },
  chipTextOn: {
    color: C.emeraldL,
  },
  /* .pill */
  pill: {
    height: 30,
    minWidth: 32,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: W.w12,
    borderRadius: 6,
    backgroundColor: 'transparent',
  },
  pillOn: {
    borderColor: EM.border,
    backgroundColor: EM.bg,
  },
  pillText: {
    color: W.w46,
    fontSize: 12,
    fontWeight: '500',
  },
  pillTextOn: {
    color: C.emerald,
  },
  /* .toggle */
  toggle: {
    width: 44,
    height: 24,
    borderRadius: 9999,
    backgroundColor: W.w10,
    borderWidth: 1,
    borderColor: W.w14,
    justifyContent: 'center',
  },
  toggleOn: {
    backgroundColor: EM.bg,
    borderColor: EM.border,
  },
  toggleKnob: {
    width: 18,
    height: 18,
    borderRadius: 9999,
    backgroundColor: C.white,
    marginLeft: 2,
  },
  toggleKnobOn: {
    transform: [{ translateX: 20 }],
    backgroundColor: C.emerald,
  },
  togglePressed: {
    opacity: 0.8,
  },
  /* .field */
  field: {
    height: 40,
    borderWidth: 1,
    borderColor: W.w14,
    borderRadius: 6,
    backgroundColor: 'transparent',
    color: C.white,
    fontSize: 14,
  },
  fieldFocus: {
    borderColor: 'rgba(52,211,153,0.6)',
    shadowColor: 'rgba(52,211,153,0.25)',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 1,
    shadowRadius: 2,
    elevation: 2,
  },
  /* .dot */
  dot: {
    width: 8,
    height: 8,
    borderRadius: 2,
  },
  dotOn: {
    backgroundColor: C.emerald,
  },
  dotWarn: {
    backgroundColor: C.amber,
  },
  dotDanger: {
    backgroundColor: '#f87171',
  },
  dotOff: {
    backgroundColor: 'rgba(255,255,255,0.25)',
  },
  /* StatusItem */
  statusItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusLabel: {
    color: W.w46,
    fontSize: 14,
  },
  statusWord: {
    fontWeight: '500',
    fontSize: 14,
  },
  /* SignalBars */
  bars: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 3,
  },
  bar: {
    width: 3,
    borderRadius: 1,
  },
  /* Chapter */
  chapter: {
    marginTop: 36,
  },
  chapterHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: W.w12,
    paddingBottom: 8,
  },
  chapterIndex: {
    color: W.w46,
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  chapterTitle: {
    color: C.white,
    fontSize: 18,
    fontWeight: '500',
  },
  chapterBody: {
    paddingTop: 24,
  },
});