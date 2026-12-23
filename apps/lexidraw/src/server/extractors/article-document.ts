import { DOMParser } from "linkedom";
import { type DefaultTreeAdapterTypes, defaultTreeAdapter, parse } from "parse5";

export function parseArticleDocument(html: string, url: string): Document {
  const dom = new DOMParser().parseFromString("", "text/html");
  const document = dom as unknown as Document;
  // Copy the parsed tree directly. Reparsing its serialization can move
  // elements, such as a table inside a paragraph in a quirks-mode page.
  const pending: { source: DefaultTreeAdapterTypes.ParentNode; target: Node }[] = [
    { source: parse(html, { scriptingEnabled: false }), target: document },
  ];
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    for (const child of entry.source.childNodes) {
      if (defaultTreeAdapter.isElementNode(child)) {
        const element = document.createElementNS(
          child.namespaceURI,
          child.tagName,
        );
        for (const { name, namespace, prefix, value } of child.attrs) {
          element.setAttributeNS(
            namespace ?? null,
            prefix ? `${prefix}:${name}` : name,
            value,
          );
        }
        entry.target.appendChild(element);
        pending.push(
          "content" in child
            ? {
                source: child.content,
                target: (element as HTMLTemplateElement).content,
              }
            : { source: child, target: element },
        );
      } else if (defaultTreeAdapter.isTextNode(child)) {
        entry.target.appendChild(document.createTextNode(child.value));
      } else if (defaultTreeAdapter.isCommentNode(child)) {
        entry.target.appendChild(document.createComment(child.data));
      } else if (defaultTreeAdapter.isDocumentTypeNode(child)) {
        document.appendChild(
          dom.createDocumentType(
            child.name,
            child.publicId,
            child.systemId,
          ) as unknown as DocumentType,
        );
      }
    }
  }
  Object.defineProperties(document, {
    documentURI: { value: url },
    baseURI: {
      get() {
        const href = document.querySelector("base[href]")?.getAttribute("href");
        return (href && URL.parse(href, url)?.href) || url;
      },
    },
  });
  return document;
}
