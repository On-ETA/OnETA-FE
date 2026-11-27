import React from "react";
import { Pressable, StyleSheet } from "react-native";
import Svg, { Circle } from "react-native-svg";

import { colors } from "../theme";

export function LocationToggleButton({ enabled, following, onPress }) {
  const activeStatus = following ? "지도가 현재 위치를 따라가는 중입니다." : "지도에 현재 위치를 표시하는 중입니다.";
  const accessibilityHint = enabled
    ? `${activeStatus} 누르면 현재 위치 사용을 끕니다.`
    : "누르면 지도가 현재 위치를 따라갑니다.";

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel="현재 위치 사용"
      accessibilityHint={accessibilityHint}
      accessibilityState={{ checked: enabled }}
      onPress={onPress}
      style={[styles.button, enabled && styles.enabled]}
    >
      <Svg width={24} height={24} viewBox="0 0 24 24" accessible={false}>
        <Circle cx={12} cy={12} r={8} fill={following ? colors.main : "none"}
          stroke={colors.gray08} strokeWidth={1.8} />
        <Circle cx={12} cy={12} r={3} fill={enabled ? colors.main : "none"}
          stroke={colors.gray08} strokeWidth={1.4} />
      </Svg>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 46,
    height: 46,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.gray04,
    backgroundColor: colors.white,
    elevation: 2,
    shadowColor: "#000000",
    shadowOpacity: 0.12,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 3,
  },
  enabled: {
    backgroundColor: colors.sub,
    borderColor: colors.main,
  },
});
