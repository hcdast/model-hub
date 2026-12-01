export const studioFfmpeg = () => process.env.DRAMA_FFMPEG_PATH || require('@ffmpeg-installer/ffmpeg').path as string;
export const studioFfprobe = () => process.env.DRAMA_FFPROBE_PATH || process.env.MEDIA_FFPROBE_PATH || require('@ffprobe-installer/ffprobe').path as string;
