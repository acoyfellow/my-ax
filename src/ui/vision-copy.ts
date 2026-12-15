export async function visionCopy(file: File): Promise<File> {
  if(file.size<=320*1024 || file.type==='image/gif' || typeof createImageBitmap!=='function') return file;
  const bitmap=await createImageBitmap(file);
  try {
    const scale=Math.min(1,2560/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));
    canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const ctx=canvas.getContext('2d');
    if(!ctx)return file;
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const blob=await new Promise<Blob|null>(done=>canvas.toBlob(done,'image/webp',0.94));
    if(!blob || blob.type!=='image/webp' || blob.size>=file.size)return file;
    return new File([blob],'vision.webp',{type:blob.type});
  }finally{bitmap.close()}
}
