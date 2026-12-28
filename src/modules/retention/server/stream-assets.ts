import { streamChat } from "@/lib/stream-chat";
import { streamVideo } from "@/lib/stream-video";

import type { StreamAssetDeleter } from "./deletion-executor";
import {
  extractStreamSessionFromTranscriptionUrl,
  isStreamNotFoundError,
} from "./policy-logic";

export function createStreamAssetDeleter(): StreamAssetDeleter {
  return {
    async deleteTranscriptions(meetingId: string) {
      const call = streamVideo.video.call("default", meetingId);
      let transcriptions: Array<{
        filename: string;
        url: string;
        session_id?: string;
      }> = [];
      let fallbackSessionId: string | null = null;

      try {
        const listed = await call.listTranscriptions();
        transcriptions = (listed.transcriptions ?? []) as Array<{
          filename: string;
          url: string;
          session_id?: string;
        }>;
      } catch (error) {
        if (isStreamNotFoundError(error)) {
          return { deletedCount: 0 };
        }
        throw error;
      }

      if (transcriptions.length === 0) {
        return { deletedCount: 0 };
      }

      let deletedCount = 0;
      for (const item of transcriptions) {
        let session =
          item.session_id ??
          extractStreamSessionFromTranscriptionUrl(item.url ?? "");

        if (!session) {
          if (fallbackSessionId === null) {
            try {
              const callDetails = await call.get();
              fallbackSessionId = callDetails.call.session?.id ?? "";
            } catch (error) {
              if (!isStreamNotFoundError(error)) throw error;
              fallbackSessionId = "";
            }
          }
          session = fallbackSessionId || null;
        }

        if (!session || !item.filename) {
          throw new Error(
            `Unable to determine Stream session for transcription "${item.filename || "unknown"}"`
          );
        }

        try {
          await call.deleteTranscription({
            session,
            filename: item.filename,
          });
          deletedCount += 1;
        } catch (error) {
          if (isStreamNotFoundError(error)) {
            continue;
          }
          throw error;
        }
      }

      return { deletedCount };
    },

    async deleteRecordings(meetingId: string) {
      const call = streamVideo.video.call("default", meetingId);
      let recordings: Array<{ session_id: string; filename: string }> = [];

      try {
        const listed = await call.listRecordings();
        recordings = listed.recordings ?? [];
      } catch (error) {
        if (isStreamNotFoundError(error)) {
          return { deletedCount: 0 };
        }
        throw error;
      }

      let deletedCount = 0;
      for (const rec of recordings) {
        try {
          await call.deleteRecording({
            session: rec.session_id,
            filename: rec.filename,
          });
          deletedCount += 1;
        } catch (error) {
          if (isStreamNotFoundError(error)) {
            continue;
          }
          throw error;
        }
      }

      return { deletedCount };
    },

    async deleteChatChannel(meetingId: string) {
      try {
        const channel = streamChat.channel("messaging", meetingId);
        await channel.delete({ hard_delete: true });
        return { deleted: true };
      } catch (error) {
        if (isStreamNotFoundError(error)) {
          return { deleted: false };
        }
        throw error;
      }
    },

    async deleteCall(meetingId: string) {
      try {
        const call = streamVideo.video.call("default", meetingId);
        await call.delete({ hard: true });
        return { deleted: true };
      } catch (error) {
        if (isStreamNotFoundError(error)) {
          return { deleted: false };
        }
        throw error;
      }
    },
  };
}
