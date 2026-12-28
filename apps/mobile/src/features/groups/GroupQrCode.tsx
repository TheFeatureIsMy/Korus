import { QrCode } from "@t3tools/shared/qrCode";
import { View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";

function buildQrPathData(qrCode: ReturnType<typeof QrCode.encodeText>, marginSize: number): string {
  const commands: Array<string> = [];
  for (let y = 0; y < qrCode.size; y += 1) {
    let runStart = -1;
    for (let x = 0; x <= qrCode.size; x += 1) {
      const isDark = x < qrCode.size && qrCode.getModule(x, y);
      if (isDark) {
        if (runStart === -1) runStart = x;
        continue;
      }
      if (runStart === -1) continue;
      commands.push(
        `M${runStart + marginSize} ${y + marginSize}h${x - runStart}v1H${runStart + marginSize}z`,
      );
      runStart = -1;
    }
  }
  return commands.join("");
}

export function GroupQrCode({
  value,
  size = 160,
  marginSize = 2,
}: {
  readonly value: string;
  readonly size?: number;
  readonly marginSize?: number;
}) {
  const qrCode = QrCode.encodeText(value, QrCode.Ecc.MEDIUM);
  const viewBoxSize = qrCode.size + marginSize * 2;
  const pathData = buildQrPathData(qrCode, marginSize);

  return (
    <View className="self-center overflow-hidden rounded-xl bg-white p-2.5">
      <Svg width={size} height={size} viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}>
        <Rect width={viewBoxSize} height={viewBoxSize} fill="#ffffff" />
        <Path d={pathData} fill="#000000" />
      </Svg>
    </View>
  );
}
