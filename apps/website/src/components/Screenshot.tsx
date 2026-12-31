import { useState } from 'react';
import { ImageOff } from 'lucide-react';

interface ScreenshotProps {
  src: string;
  alt: string;
  caption?: string;
  className?: string;
  priority?: boolean;
  imgClassName?: string;
}

/**
 * Framed product screenshot. Renders a quiet fallback when an image is not present
 * in the build instead of a broken image icon.
 */
export function Screenshot({ src, alt, caption, className = '', priority = false, imgClassName = '' }: ScreenshotProps) {
  const [failed, setFailed] = useState(false);
  return (
    <figure className={className}>
      <div className="overflow-hidden rounded-md border border-line bg-deep shadow-[0_1px_0_rgba(255,255,255,0.02),0_24px_60px_-30px_rgba(0,0,0,0.7)]">
        {failed ? (
          <div className="flex aspect-[16/10] w-full flex-col items-center justify-center gap-2 bg-panel px-6 text-center">
            <ImageOff className="h-5 w-5 text-faint" aria-hidden="true" />
            <span className="max-w-sm font-mono text-[11.5px] leading-relaxed text-faint">{alt}</span>
          </div>
        ) : (
          <img
            src={src}
            alt={alt}
            loading={priority ? 'eager' : 'lazy'}
            decoding="async"
            onError={() => setFailed(true)}
            className={`block h-auto w-full ${imgClassName}`}
          />
        )}
      </div>
      {caption ? (
        <figcaption className="mt-2.5 flex items-baseline gap-2 font-mono text-[11px] text-faint">
          <span className="text-accent/80">/</span>
          <span>{caption}</span>
        </figcaption>
      ) : null}
    </figure>
  );
}
