#include "Raster.h"
#include <stdlib.h>
#include <string.h>
#include <zlib.h>

static int geometry(uint32_t w,uint32_t h){return w&&h&&w<=SSJ_MAX_SIDE&&h<=SSJ_MAX_SIDE&&(uint64_t)w*h<=SSJ_MAX_PIXELS;}
static uint32_t be32(const unsigned char *p){return ((uint32_t)p[0]<<24)|((uint32_t)p[1]<<16)|((uint32_t)p[2]<<8)|p[3];}
static void put32(unsigned char *p,uint32_t v){p[0]=v>>24;p[1]=v>>16;p[2]=v>>8;p[3]=v;}
static const unsigned char pngSig[]={137,80,78,71,13,10,26,10};
static int is(const unsigned char *p,const char *t){return !memcmp(p,t,4);}
// Validate actual decompressed scanlines, not just an IHDR claim: single zlib
// member, exact geometry including Adam7, complete trailer and no trailing data.
static int pngStream(unsigned char *idat,size_t n,uint32_t w,uint32_t h,unsigned depth,unsigned color,unsigned adam){
    static const unsigned channels[]={1,0,3,1,2,0,4};
    static const unsigned x0[]={0,4,0,2,0,1,0},y0[]={0,0,4,0,2,0,1},xs[]={8,8,4,4,2,2,1},ys[]={8,8,8,4,4,2,2};
    unsigned char row[1+SSJ_MAX_SIDE*8];if(!n)return 0;
    z_stream z={0};if(inflateInit(&z)!=Z_OK)return 0;z.next_in=idat;z.avail_in=(uInt)n;int rc=Z_OK,ok=0;
    for(unsigned i=0;i<(adam?7u:1u);i++){
        uint32_t pw=adam?(w>x0[i]?(w-x0[i]+xs[i]-1)/xs[i]:0):w,ph=adam?(h>y0[i]?(h-y0[i]+ys[i]-1)/ys[i]:0):h;
        if(!pw||!ph)continue;unsigned rowBytes=1+(pw*channels[color]*depth+7)/8;
        for(uint32_t y=0;y<ph;y++){
            if(rc==Z_STREAM_END)goto done;
            z.next_out=row;z.avail_out=rowBytes;rc=inflate(&z,Z_NO_FLUSH);
            if((rc!=Z_OK&&rc!=Z_STREAM_END)||z.avail_out||row[0]>4)goto done;
        }
    }
    if(rc!=Z_STREAM_END){z.next_out=row;z.avail_out=1;rc=inflate(&z,Z_FINISH);if(z.avail_out!=1)goto done;}
    ok=rc==Z_STREAM_END&&!z.avail_in;
done:inflateEnd(&z);return ok;
}
int ssj_png(const void *bytes,size_t n,int wire,struct SSJRaster *out){
    const unsigned char *p=bytes;memset(out,0,sizeof(*out));if(!p||n<45||n>SSJ_IMAGE_MAX||memcmp(p,pngSig,8))return 0;
    unsigned char *clean=malloc(n),*compressed=malloc(n);if(!clean||!compressed){free(clean);free(compressed);return 0;}memcpy(clean,p,8);
    size_t pos=8,used=8,cn=0;unsigned depth=0,color=0,adam=0,chunks=0,palette=0;uint32_t w=0,h=0;int trns=0,idat=0,afterIDAT=0,end=0;
    while(pos<n){if(n-pos<12||++chunks>32768)goto fail;
        uint32_t len=be32(p+pos);if(len>n-pos-12)goto fail;
        const unsigned char *t=p+pos+4,*v=t+4;size_t all=(size_t)len+12;
        for(unsigned k=0;k<4;k++)if(!((t[k]>='A'&&t[k]<='Z')||(t[k]>='a'&&t[k]<='z')))goto fail;
        if((t[2]&32)||crc32(0,t,len+4)!=be32(v+len))goto fail;int keep=1;
        if(is(t,"IHDR")){
            if(pos!=8||len!=13)goto fail;w=be32(v);h=be32(v+4);depth=v[8];color=v[9];adam=v[12];
            if(!geometry(w,h)||v[10]||v[11]||adam>1)goto fail;
            int gd=depth==1||depth==2||depth==4||depth==8||depth==16;
            if(!gd||!((color==0)||(color==3&&depth<=8)||((color==2||color==4||color==6)&&depth>=8)))goto fail;
            if(wire&&(depth!=8||(color!=2&&color!=6)||adam))goto fail;
        }else if(!w)goto fail;
        else if(is(t,"PLTE")){if(idat||trns||palette||!len||len%3||len>768||color==0||color==4)goto fail;palette=len/3;if(color==3&&palette>(1u<<depth))goto fail;}
        else if(is(t,"tRNS")){if(idat||trns++||!((color==0&&len==2)||(color==2&&len==6)||(color==3&&len&&len<=palette)))goto fail;}
        else if(is(t,"IDAT")){if(afterIDAT||(color==3&&!palette))goto fail;memcpy(compressed+cn,v,len);cn+=len;idat=1;}
        else if(is(t,"IEND")){if(!idat||len||pos+all!=n)goto fail;end=1;}
        else{ // Never give profiles, compressed text, Exif or application chunks to a decoder.
            if(!(t[0]&32)||is(t,"acTL")||is(t,"fcTL")||is(t,"fdAT"))goto fail;keep=0;
            if(wire&&!is(t,"sRGB")&&!is(t,"gAMA")&&!is(t,"pHYs")&&!is(t,"cHRM")&&!is(t,"sBIT")&&!is(t,"bKGD"))goto fail;
        }
        if(idat&&!is(t,"IDAT"))afterIDAT=1;if(keep){memcpy(clean+used,p+pos,all);used+=all;}pos+=all;
    }
    if(!end||!pngStream(compressed,cn,w,h,depth,color,adam))goto fail;
    free(compressed);*out=(struct SSJRaster){clean,used,w,h};return 1;
fail:free(compressed);free(clean);return 0;
}

// Accept classic single-IFD strip-based grayscale / RGB(A) TIFF. Rebuild the
// IFD from an explicit tag allowlist BEFORE asking Apple to decode pixels. Drop
// profiles, text, Exif, orientation transforms and pointer-bearing custom tags.
struct Tag {const unsigned char *p;uint32_t count;unsigned type;};
static unsigned u16(const unsigned char *p,int le){return le?(unsigned)p[0]+256u*p[1]:(unsigned)p[1]+256u*p[0];}
static uint32_t u32(const unsigned char *p,int le){return le?(uint32_t)u16(p,1)+((uint32_t)u16(p+2,1)<<16):be32(p);}
static uint32_t val(struct Tag t,uint32_t i,int le){if(!t.p||i>=t.count)return 0;return t.type==3?u16(t.p+2*i,le):u32(t.p+4*i,le);}
static int allowedTIFF(unsigned k){switch(k){case 256:case 257:case 258:case 259:case 262:case 266:case 273:case 274:case 277:case 278:case 279:case 284:case 317:case 338:case 339:return 1;default:return 0;}}
int ssj_tiff(const void *bytes,size_t n,struct SSJRaster *out){
    const unsigned char *p=bytes;memset(out,0,sizeof(*out));if(!p||n<14||n>SSJ_TIFF_MAX)return 0;
    int le=!memcmp(p,"II",2);if((!le&&memcmp(p,"MM",2))||u16(p+2,le)!=42)return 0;
    size_t base=u32(p+4,le);if(base<8||base>n-6)return 0;unsigned count=u16(p+base,le);
    if(!count||count>1024||count>(n-base-6)/12||u32(p+base+2+12*count,le))return 0;
    struct Tag a[340]={0};unsigned prev=0, kept=0;unsigned char *b=malloc(n);if(!b)return 0;memcpy(b,p,n);
    for(unsigned i=0;i<count;i++){
        const unsigned char *e=p+base+2+12*i;unsigned k=u16(e,le),type=u16(e+2,le);uint32_t c=u32(e+4,le);
        if(k<=prev||k==330||k==322||k==323||k==324||k==325)goto fail;prev=k;
        if(!allowedTIFF(k))continue; // unknown tags never reach the ImageIO parser
        if((type!=3&&type!=4)||!c||c>SSJ_MAX_SIDE)goto fail;
        size_t sz=c*(type==3?2u:4u);const unsigned char *v=e+8;
        if(sz>4){uint32_t off=u32(v,le);if(off<8||off>n||sz>n-off||(off<base+6+12*count&&off+sz>base))goto fail;v=p+off;}
        if(k!=258&&k!=273&&k!=279&&k!=339&&c!=1)goto fail;
        a[k]=(struct Tag){v,c,type};memcpy(b+base+2+12*kept++,e,12);
    }
    uint32_t w=val(a[256],0,le),h=val(a[257],0,le),photo=val(a[262],0,le),spp=val(a[277],0,le),comp=a[259].p?val(a[259],0,le):1;
    if(!a[277].p)spp=1;if(!geometry(w,h)||!a[262].p||photo>2||(photo<2?(spp!=1&&spp!=2):(spp!=3&&spp!=4)))goto fail;
    if((a[266].p&&val(a[266],0,le)!=1)||(a[274].p&&val(a[274],0,le)!=1)||(a[284].p&&val(a[284],0,le)!=1))goto fail;
    if(comp!=1&&comp!=5&&comp!=8&&comp!=32946&&comp!=32773)goto fail;
    if(a[317].p&&val(a[317],0,le)!=1&&val(a[317],0,le)!=2)goto fail;
    if(a[258].count!=spp)goto fail;for(unsigned i=0;i<spp;i++)if(val(a[258],i,le)!=8)goto fail;
    int alpha=(photo<2?spp==2:spp==4);if(alpha?(!a[338].p||(val(a[338],0,le)!=1&&val(a[338],0,le)!=2)):a[338].p!=NULL)goto fail;
    if(a[339].p){if(a[339].count!=spp)goto fail;for(unsigned i=0;i<spp;i++)if(val(a[339],i,le)!=1)goto fail;}
    uint32_t rows=a[278].p?val(a[278],0,le):h;if(!rows)goto fail;uint32_t strips=1+(h-1)/rows;
    if(a[273].count!=strips||a[279].count!=strips)goto fail;
    for(uint32_t i=0;i<strips;i++){uint32_t off=val(a[273],i,le),sz=val(a[279],i,le);if(!sz||off<8||off>n||sz>n-off||(off<base+6+12*count&&(size_t)off+sz>base))goto fail;
        uint32_t rh=h-i*rows;if(rh>rows)rh=rows;if(comp==1&&sz!=(size_t)rh*w*spp)goto fail;}
    b[base+(le?0:1)]=kept&255;b[base+(le?1:0)]=kept>>8;memset(b+base+2+12*kept,0,4);
    *out=(struct SSJRaster){b,n,w,h};return 1;
fail:free(b);return 0;
}
static void chunk(unsigned char *q,const char *t,uint32_t len){put32(q,len);memcpy(q+4,t,4);put32(q+len+8,(uint32_t)crc32(0,q+4,len+4));}
int ssj_encode(unsigned char *pixels,uint32_t w,uint32_t h,size_t stride,struct SSJRaster *out){
    memset(out,0,sizeof(*out));if(!pixels||!geometry(w,h)||stride<(size_t)w*4+1)return 0;
    size_t scan=1+(size_t)w*4;for(uint32_t y=0;y<h;y++){
        unsigned char *line=pixels+y*stride;for(uint32_t x=0;x<w;x++){
            unsigned char *s=line+4*x;unsigned a=s[3];if(a==255)continue;for(unsigned k=0;k<3;k++){unsigned v=a?((unsigned)s[k]*255+a/2)/a:0;s[k]=(unsigned char)(v>255?255:v);}
        }
        // Sub filter. Work right-to-left so original left samples remain intact.
        for(size_t i=w*4;i-->4;)line[i]=(unsigned char)(line[i]-line[i-4]);
        unsigned char *dst=pixels+y*scan;memmove(dst+1,line,scan-1);dst[0]=1;
    }
    unsigned char *b=malloc(SSJ_IMAGE_MAX);if(!b)return 0;unsigned long cn=SSJ_IMAGE_MAX-57;
    if(compress2(b+41,&cn,pixels,(unsigned long)(scan*h),Z_DEFAULT_COMPRESSION)!=Z_OK){free(b);return 0;}
    memcpy(b,pngSig,8);put32(b+16,w);put32(b+20,h);b[24]=8;b[25]=6;b[26]=b[27]=b[28]=0;
    chunk(b+8,"IHDR",13);chunk(b+33,"IDAT",(uint32_t)cn);chunk(b+45+cn,"IEND",0);
    *out=(struct SSJRaster){b,57+cn,w,h};return 1;
}
