import { describe, expect, it } from "vite-plus/test";
import { makeWorkspaceFileDropHandlers, splitTransferredFiles } from "./workspaceFileDrop";

describe("makeWorkspaceFileDropHandlers", () => {
  it("suppresses the drop overlay and ignores dropped files while disabled", () => {
    const states: boolean[] = [];
    const added: File[][] = [];
    const handlers = makeWorkspaceFileDropHandlers({
      setDragActive: (active) => states.push(active),
      addFiles: (files) => added.push(files),
      addFolders: () => {},
      disabled: true,
    });
    const file = new File(["secret"], "note.txt", { type: "text/plain" });
    let prevented = 0;
    const event = {
      dataTransfer: {
        types: ["Files"],
        files: [file],
        items: [
          {
            kind: "file",
            type: "text/plain",
            getAsFile: () => file,
            webkitGetAsEntry: () => ({ isDirectory: false }),
          },
        ],
        dropEffect: "copy",
      },
      relatedTarget: null,
      currentTarget: { contains: () => false },
      preventDefault: () => {
        prevented += 1;
      },
    };

    handlers.onDragEnter(event);
    handlers.onDragOver(event);
    handlers.onDrop(event);

    expect(states).toEqual([false, false, false]);
    expect(added).toEqual([]);
    expect(prevented).toBe(3);
    expect(event.dataTransfer.dropEffect).toBe("none");
  });
});

describe("splitTransferredFiles", () => {
  it("separates copied folders from files before attachment validation", () => {
    const folder = new File([], "photos.png");
    const emptyFile = new File([], "empty.txt");
    const image = new File(["image"], "photo.png", { type: "image/png" });

    expect(
      splitTransferredFiles({
        files: [folder, emptyFile, image],
        items: [
          {
            kind: "string",
            getAsFile: () => null,
            webkitGetAsEntry: () => null,
          },
          {
            kind: "file",
            getAsFile: () => folder,
            webkitGetAsEntry: () => ({ isDirectory: true }),
          },
          {
            kind: "file",
            getAsFile: () => emptyFile,
            webkitGetAsEntry: () => ({ isDirectory: false }),
          },
          {
            kind: "file",
            getAsFile: () => image,
            webkitGetAsEntry: () => null,
          },
        ],
      }),
    ).toEqual({ files: [emptyFile, image], folders: [folder], unreadyImages: 0 });
  });
});
