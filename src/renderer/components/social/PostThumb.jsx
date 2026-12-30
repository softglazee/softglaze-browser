import { useEffect, useState } from 'react';
import { Film } from 'lucide-react';
import { softglazeApi } from '@/lib/softglazeApi.js';

// A small picture of a post: its cover image, or the first frame of its video.
export default function PostThumb({ post, className = 'h-12 w-9' }) {
  const [url, setUrl] = useState('');
  const file = post.coverPath || post.videoPath;
  useEffect(() => {
    let live = true; setUrl('');
    if (file) softglazeApi.social.mediaUrl({ path: file }).then((r) => { if (live && r && r.url) setUrl(r.url); }).catch(() => {});
    return () => { live = false; };
  }, [file]);
  const cls = 'h-full w-full object-cover';
  return (
    <span className={`shrink-0 overflow-hidden rounded-md bg-secondary grid place-items-center ${className}`} aria-hidden="true">
      {!url ? <Film className="w-4 h-4 text-muted-foreground" />
        : post.coverPath ? <img src={url} alt="" className={cls} onError={() => setUrl('')} />
          : <video src={`${url}#t=0.1`} muted playsInline preload="metadata" className={cls} onError={() => setUrl('')} />}
    </span>
  );
}
