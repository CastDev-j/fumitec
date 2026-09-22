import { View, StyleSheet } from 'react-native';
import Svg, { Defs, LinearGradient, Stop, Path, Ellipse } from 'react-native-svg';
import { C } from './theme';

export default function SprayLogo({ size = 80 }: { size?: number }) {
  return (
    <View style={[styles.box, { width: size, height: size }]}>
      <Svg width={size} height={size} viewBox="0 0 200 200">
        <Defs>
          <LinearGradient id="drop" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#6ee7b7" />
            <Stop offset="0.55" stopColor={C.emerald} />
            <Stop offset="1" stopColor={C.emeraldDk} />
          </LinearGradient>
        </Defs>
        <Path
          d="M100 34 C 62 82 44 110 44 140 A 56 56 0 1 0 156 140 C 156 110 138 82 100 34 Z"
          fill="url(#drop)"
        />
        <Ellipse cx="80" cy="120" rx="14" ry="20" fill="rgba(255,255,255,0.32)" />
        <Ellipse cx="86" cy="112" rx="6" ry="10" fill="rgba(255,255,255,0.55)" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});