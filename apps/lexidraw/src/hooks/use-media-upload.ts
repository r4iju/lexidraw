import { useMutation } from "@tanstack/react-query";
import { put } from "@vercel/blob/client";
import { useCallback } from "react";
import { IMAGE, VIDEO } from "~/lib/media-kinds";
import { type Upload, uploadMedia } from "~/lib/media-upload";
import { useTRPC } from "~/trpc/react";

/** Uploads images into `entityId`'s storage; see `uploadMedia`. */
export function useImageUpload(entityId: string): Upload {
  const trpc = useTRPC();
  const { mutateAsync: sign } = useMutation(
    trpc.entities.generateUploadUrl.mutationOptions(),
  );
  return useCallback(
    (file, onProgress) =>
      uploadMedia(file, IMAGE, {
        sign: (contentType) => sign({ entityId, contentType, mode: "direct" }),
        send: put,
        onProgress,
      }),
    [entityId, sign],
  );
}

/** Uploads videos into `entityId`'s storage; see `uploadMedia`. */
export function useVideoUpload(entityId: string): Upload {
  const trpc = useTRPC();
  const { mutateAsync: sign } = useMutation(
    trpc.entities.generateVideoUploadUrl.mutationOptions(),
  );
  return useCallback(
    (file, onProgress) =>
      uploadMedia(file, VIDEO, {
        sign: (contentType) => sign({ entityId, contentType, mode: "direct" }),
        send: put,
        onProgress,
      }),
    [entityId, sign],
  );
}
