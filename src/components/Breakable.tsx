import { Fragment } from "react";

/**
 * A hostname, URL, or email that may wrap after its dots, slashes, and @ instead of in the middle of a word
 * ("docs-gateway." / "acme.workers.dev"). Use it with `break-words`, which still breaks a part that's too
 * long on its own.
 */
export function Breakable({ text }: { text: string }) {
  // After a slash or @, or a dot before a letter, so IP addresses, version numbers, and "*." stay whole.
  // Never between the two slashes of "//".
  const split = text.split(/(?<=[/@])(?!\/)|(?<=[^*]\.)(?=[A-Za-z])/);
  // A last piece under 3 characters stays with the one before it, so "cloudflare.com/*" never leaves "*" alone on a line.
  const last = split[split.length - 1];
  const parts = split.length > 1 && last !== undefined && last.length < 3 ? [...split.slice(0, -2), split.slice(-2).join("")] : split;
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {/* A piece without spaces is one box, so the browser can't break it at a hyphen ("cursor-" / "mcp/"); it still
              breaks inside when it's wider than the column. Pieces of a sentence stay plain text. */}
          {/\s/.test(part) ? part : <span className="inline-block max-w-full wrap-anywhere">{part}</span>}
          {i < parts.length - 1 && <wbr />}
        </Fragment>
      ))}
    </>
  );
}
