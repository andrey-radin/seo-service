import sys, re, json, urllib.request
from html.parser import HTMLParser

class TextExtractor(HTMLParser):
    block = {'address','article','aside','blockquote','div','dl','dt','dd','fieldset','figcaption','figure','footer','form','h1','h2','h3','h4','h5','h6','header','hr','li','main','nav','ol','p','pre','section','table','tr','ul','br'}
    skip = {'script','style','svg','noscript'}
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out=[]; self.skipping=0; self.links=[]; self.assets=[]; self.href=None; self.in_main=False
    def handle_starttag(self, tag, attrs):
        tag=tag.lower(); a=dict(attrs)
        if tag in self.skip: self.skipping+=1
        if self.skipping: return
        if tag=='main': self.in_main=True
        if tag=='a' and a.get('href'): self.href=a['href']
        if tag=='img' and a.get('src'): self.assets.append(a['src'])
        if tag in ('h1','h2','h3','h4','h5','h6'): self.out.append('\n\n'+'#'*int(tag[1])+' ')
        elif tag=='li': self.out.append('\n- ')
        elif tag in self.block: self.out.append('\n')
        if tag in ('a','video','source','iframe') and a.get('href'): self.assets.append(a['href'])
        if tag in ('video','source','iframe') and a.get('src'): self.assets.append(a['src'])
    def handle_endtag(self,tag):
        tag=tag.lower()
        if tag in self.skip:
            if self.skipping: self.skipping-=1
            return
        if self.skipping: return
        if tag=='a' and self.href: self.links.append(self.href); self.href=None
        if tag=='main': self.in_main=False
        if tag in self.block: self.out.append('\n')
    def handle_data(self,data):
        if not self.skipping:
            self.out.append(re.sub(r'\s+',' ',data))

url=sys.argv[1]; outfile=sys.argv[2]
html=urllib.request.urlopen(url,timeout=30).read().decode('utf-8')
p=TextExtractor(); p.feed(html)
title=re.search(r'<title>(.*?)</title>',html,re.S)
text=re.sub(r'\n\s*\n+', '\n\n', ''.join(p.out)).strip()
text=re.sub(r'[ \t]+',' ',text)
with open(outfile,'w',encoding='utf8') as f:
 f.write(f'URL: {url}\nSTATUS: 200\nTITLE: {title.group(1) if title else ""}\n\n{text}\n\nLINKS:\n'+'\n'.join(dict.fromkeys(p.links))+'\n\nASSETS:\n'+'\n'.join(dict.fromkeys(p.assets))+'\n')
print(url, '->', outfile, len(text))
