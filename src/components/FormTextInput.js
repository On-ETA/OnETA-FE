import React from "react";
import { StyleSheet, TextInput } from "react-native";

import { colors, formInputTypography, singleLineInputStyle } from "../theme";

export function FormTextInput({ style, ...props }) {
  return (
    <TextInput
      placeholderTextColor={colors.gray06}
      selectionColor={colors.gray06}
      underlineColorAndroid="transparent"
      style={[styles.input, style]}
      {...props}
    />
  );
}

const styles = StyleSheet.create({
  input: {
    height: 54,
    paddingHorizontal: 16,
    alignSelf: "stretch",
    borderWidth: 1,
    borderColor: colors.gray03,
    borderRadius: 8,
    backgroundColor: colors.gray02,
    color: colors.black,
    ...formInputTypography,
    ...singleLineInputStyle,
    fontStyle: "normal",
    letterSpacing: -0.16,
    textAlign: "left",
  },
});
