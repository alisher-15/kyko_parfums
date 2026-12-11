import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { ProductImage } from "@/components/product";
import { DECANT_ZOOM, type Slide } from "@/lib/gallery";
import { colors } from "@/theme";

/**
 * Sideways photos with dots (the website's ProductGallery). `index` is the slide the screen wants
 * shown (the selected size): when it changes the gallery scrolls there. Swiping or tapping a dot
 * moves the gallery only; the screen is not told, so the selected size stays what was chosen.
 */
export function ProductGallery({
  slides,
  index,
  seed,
  width,
  height,
  topInset = 0,
}: {
  slides: Slide[];
  index: number;
  seed: number;
  width: number;
  height: number;
  /** The header's height: the photo stands below it, the backdrop runs up under it. */
  topInset?: number;
}) {
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const [shown, setShown] = useState(index);

  const scrollTo = (i: number, animated = true) =>
    scroller.current?.scrollTo({ x: i * width, animated });
  const first = useRef(true);
  useEffect(() => {
    scrollTo(index, !first.current);
    first.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, width]);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (width) setShown(Math.round(e.nativeEvent.contentOffset.x / width));
  };

  return (
    <View testID="gallery">
      <ScrollView
        ref={scroller}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={{ width, height }}
      >
        {slides.map((s) => (
          <ProductImage
            key={s.key}
            uri={s.src}
            seed={seed}
            style={{ width, height }}
            iconSize={56}
            topInset={topInset}
            zoom={s.zoom ? DECANT_ZOOM : undefined}
            studio
          />
        ))}
      </ScrollView>
      <View style={styles.dots} accessibilityRole="tablist">
        {slides.map((s, i) => (
          <Pressable
            key={s.key}
            accessibilityRole="tab"
            accessibilityLabel={`Фото ${i + 1}: ${s.alt}`}
            aria-selected={i === shown}
            hitSlop={8}
            onPress={() => scrollTo(i)}
            style={[styles.dot, i === shown && styles.dotOn]}
          />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  dots: {
    position: "absolute",
    // Above the sheet, which slides over the photo's foot (product screen's `content`).
    bottom: 34,
    left: 0,
    right: 0,
    flexDirection: "row",
    justifyContent: "center",
    gap: 8,
  },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.line },
  dotOn: { backgroundColor: colors.gold },
});
