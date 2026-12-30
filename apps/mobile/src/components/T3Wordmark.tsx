import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  return (
    <Svg height={props.height} width={props.height} viewBox="0 0 24 24">
      <ThemedPath
        d="M5 3h4v7.6L16.4 3h4.6l-8.2 8.2L21.5 21h-4.7L9 13.9V21H5V3Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
