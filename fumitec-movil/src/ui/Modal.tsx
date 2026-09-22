import { Pressable, View, Text, StyleSheet, Modal as RNModal, ScrollView } from 'react-native';
import { C, W, W as W2 } from './theme';
import { IconBtn } from './controls';

interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  onShow?: () => void;
  children: React.ReactNode;
}

export function Modal({ open, onOpenChange, title, description, onShow, children }: ModalProps) {
  return (
    <RNModal
      visible={open}
      transparent
      animationType="fade"
      onRequestClose={() => onOpenChange(false)}
      onShow={onShow}
    >
      <Pressable style={styles.overlay} onPress={() => onOpenChange(false)}>
        <Pressable style={styles.content} onPress={(e) => e.stopPropagation()}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title}>{title}</Text>
              {description ? <Text style={styles.desc}>{description}</Text> : null}
            </View>
            <IconBtn name="xmark" onPress={() => onOpenChange(false)} />
          </View>
          <ScrollView style={styles.body} bounces={false}>
            {children}
          </ScrollView>
        </Pressable>
      </Pressable>
    </RNModal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  content: {
    width: '92%',
    maxWidth: 520,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: W.w12,
    borderRadius: 8,
    padding: 24,
    maxHeight: '90%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 16,
    borderBottomWidth: 1,
    borderBottomColor: W2.w10,
    paddingBottom: 16,
  },
  headerText: {
    flex: 1,
  },
  title: {
    color: C.white,
    fontSize: 18,
    fontWeight: '500',
  },
  desc: {
    color: W.w62,
    fontSize: 14,
    marginTop: 4,
  },
  body: {
    paddingTop: 20,
  },
});