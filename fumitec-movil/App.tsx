import { StyleSheet } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { useBleSignal } from './src/ble';
import { C } from './src/ui/theme';
import { Toaster } from './src/ui/toast';
import ConnectView from './src/screens/ConnectView';
import MainView from './src/screens/MainView';

export default function App() {
  const b = useBleSignal();
  return (
    <SafeAreaProvider>
      <SafeAreaView edges={['top', 'bottom']} style={styles.root}>
        <StatusBar style="light" />
        {b.status === 'connected' ? <MainView /> : <ConnectView />}
        <Toaster />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: C.bg,
  },
});