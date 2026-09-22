import { useEffect, useState } from 'react';
import { View, Text, StyleSheet, Animated } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { C, W } from './theme';

type Kind = 'default' | 'success' | 'error';

interface ToastItem {
  id: number;
  msg: string;
  desc?: string;
  kind: Kind;
}

let toasts: ToastItem[] = [];
let seq = 0;
const listeners = new Set<(items: ToastItem[]) => void>();

function notify() {
  listeners.forEach((l) => l([...toasts]));
}

export function toast(msg: string, opts?: { desc?: string; kind?: Kind }) {
  const item: ToastItem = {
    id: ++seq,
    msg,
    desc: opts?.desc,
    kind: opts?.kind ?? 'default',
  };
  toasts = [...toasts, item].slice(-3);
  notify();
  setTimeout(() => {
    toasts = toasts.filter((x) => x.id !== item.id);
    notify();
  }, 3200);
}

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const insets = useSafeAreaInsets();

  useEffect(() => {
    const l = (s: ToastItem[]) => setItems(s);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <View pointerEvents="none" style={[styles.wrap, { bottom: insets.bottom + 24 }]}>
      {items.map((t) => (
        <Animated.View key={t.id} style={styles.card}>
          <View
            style={[
              styles.dot,
              t.kind === 'success' ? styles.dotOk : t.kind === 'error' ? styles.dotErr : styles.dotIdle,
            ]}
          />
          <View style={styles.body}>
            <Text style={styles.msg}>{t.msg}</Text>
            {t.desc ? <Text style={styles.desc}>{t.desc}</Text> : null}
          </View>
        </Animated.View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 24,
    alignItems: 'center',
    gap: 8,
    zIndex: 100,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: W.w12,
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 16,
    maxWidth: '90%',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dotOk: {
    backgroundColor: C.emerald,
  },
  dotErr: {
    backgroundColor: '#f87171',
  },
  dotIdle: {
    backgroundColor: W.w30,
  },
  body: {
    flexShrink: 1,
  },
  msg: {
    color: C.white,
    fontSize: 14,
    fontWeight: '500',
  },
  desc: {
    color: W.w62,
    fontSize: 12,
    marginTop: 2,
  },
});