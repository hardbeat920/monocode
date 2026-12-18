import BaseMaskedView from "@react-native-masked-view/masked-view";
import type { ComponentType, ReactElement } from "react";
import type { ViewProps } from "react-native";

export interface MaskedViewProps extends ViewProps {
  maskElement: ReactElement;
  androidRenderingMode?: "software" | "hardware";
}

/**
 * The package's declarations extend `NativeMethods`, which React Native 0.88
 * removed; retype the same component so it stays usable in JSX.
 */
export const MaskedView = BaseMaskedView as unknown as ComponentType<MaskedViewProps>;
