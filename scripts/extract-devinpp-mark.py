import struct,zlib
src='/Users/devin/repos/devinpp/design/devinpp-app-icon.png'
out='/Users/devin/repos/devinpp/design/devinpp-mark-white.png'
data=open(src,'rb').read(); pos=8; raw=b''
while pos<len(data):
 n=struct.unpack('>I',data[pos:pos+4])[0]; typ=data[pos+4:pos+8]; chunk=data[pos+8:pos+8+n]; pos+=12+n
 if typ==b'IHDR': w,h,bd,ct,comp,filt,inter=struct.unpack('>IIBBBBB',chunk)
 if typ==b'IDAT': raw+=chunk
raw=zlib.decompress(raw); bpp=4; stride=w*bpp; rows=[]; i=0; prev=bytearray(stride)
for y in range(h):
 f=raw[i]; i+=1; scan=bytearray(raw[i:i+stride]); i+=stride; outrow=bytearray(stride)
 for x in range(stride):
  a=outrow[x-bpp] if x>=bpp else 0; b=prev[x]; c=prev[x-bpp] if x>=bpp else 0
  if f==0: val=scan[x]
  elif f==1: val=(scan[x]+a)&255
  elif f==2: val=(scan[x]+b)&255
  elif f==3: val=(scan[x]+((a+b)//2))&255
  else:
   p=a+b-c; pa=abs(p-a); pb=abs(p-b); pc=abs(p-c); pred=a if pa<=pb and pa<=pc else b if pb<=pc else c
   val=(scan[x]+pred)&255
  outrow[x]=val
 rows.append(outrow); prev=outrow
# Keep the tight logo region only; converts black artwork into white transparent-alpha mark.
x0,y0,x1,y1=180,120,870,900
pix=bytearray()
for y in range(y0,y1):
 row=rows[y]
 pix.append(0)
 for x in range(x0,x1):
  r,g,b,a=row[x*4:x*4+4]
  alpha=max(0,min(255,255-min(r,g,b)))
  # suppress faint squircle edge residue outside the central artwork
  if alpha<18: alpha=0
  pix.extend((255,255,255,alpha))
def chunk(t,d): return struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d)&0xffffffff)
ihdr=struct.pack('>IIBBBBB',x1-x0,y1-y0,8,6,0,0,0)
png=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',ihdr)+chunk(b'IDAT',zlib.compress(bytes(pix),9))+chunk(b'IEND',b'')
open(out,'wb').write(png)
print(out,len(png),x1-x0,y1-y0)
