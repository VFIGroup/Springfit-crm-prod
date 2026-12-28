/**
 * A made-up online shop for the automations sandbox (scripts/automation-sandbox.js): a small page
 * with products, a cart and a checkout that runs the real website code (pixel-code.js) the way
 * Shopify does (in a sandboxed frame, with Shopify's `analytics`, `browser` and `init`), and sends
 * the signed checkout and order webhooks a store would. "Time passes" moves the sandbox's own data
 * into the past, so a 30-minute reminder doesn't take 30 minutes.
 */
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';

const readBody = async (req) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  return JSON.parse(text || '{}');
};

const page = (pixelCode, products) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sandbox shop</title>
<style>body{font:16px system-ui;max-width:42rem;margin:0 auto;padding:1rem}button{font:inherit;padding:.5rem .8rem;margin:.2rem}
input{font:inherit;padding:.4rem;width:100%;box-sizing:border-box}label{display:block;margin:.4rem 0}li{margin:.4rem 0}#log{color:#555}</style></head><body>
<h1>Sandbox shop (made up)</h1>
<ul id="products"></ul><h2>Cart</h2><ul id="cart"></ul>
<h2>Checkout</h2><label>Name <input id="name" value="Tara Demo"></label><label>Phone <input id="phone" value="+919845550001"></label>
<button id="checkout">Enter details at the checkout</button><button id="buy">Buy</button>
<h2>Time</h2><button data-skip="35">35 minutes pass</button><button data-skip="180">3 hours pass</button>
<p id="log" role="status"></p>
<script>
const PRODUCTS=${JSON.stringify(products)};
const cart=[];let checkout=null;let n=0;
const clientId=localStorage.clientId||(localStorage.clientId='sandbox-'+Math.random().toString(36).slice(2,14));
const say=(text)=>{document.getElementById('log').textContent=text};
const variant=(p)=>({id:String(p.id)+'1',product:{id:String(p.id),url:'/products/'+p.handle}});
const frame=document.createElement('iframe');frame.setAttribute('sandbox','allow-scripts');frame.hidden=true;
const shim=\`const L={};const waits={};let w=0;const ask=(m)=>new Promise(r=>{const i=++w;waits[i]=r;parent.postMessage({...m,i},'*')});
const analytics={subscribe:(name,fn)=>{(L[name]=L[name]||[]).push(fn)}};
const browser={localStorage:{getItem:(k)=>ask({get:k}),setItem:(k,v)=>ask({set:k,v})}};
const init={customerPrivacy:{marketingAllowed:true},data:{customer:null}};
const api={customerPrivacy:{subscribe(){}}};
addEventListener('message',(e)=>{if(e.data.i)return waits[e.data.i](e.data.value);(L[e.data.name]||[]).forEach(fn=>fn(e.data))});\`;
frame.srcdoc='<script>'+shim+'<\\/script><script>'+${JSON.stringify(pixelCode).replace(/</g, '\\u003c')}+'<\\/script>';
document.body.append(frame);
addEventListener('message',(e)=>{const m=e.data;if(!m.i)return;if(m.set)localStorage[m.set]=m.v;
frame.contentWindow.postMessage({i:m.i,value:m.get?localStorage[m.get]??null:null},'*')});
const fire=(name,data)=>frame.contentWindow.postMessage({name,id:clientId+'-'+Date.now()+'-'+(++n),clientId,data},'*');
const post=(path,body)=>fetch(path,{method:'POST',body:JSON.stringify(body)}).then(r=>r.json());
const who=()=>({name:document.getElementById('name').value,phone:document.getElementById('phone').value});
function draw(){document.getElementById('cart').replaceChildren(...cart.map(({p,q})=>{const li=document.createElement('li');li.textContent=p.title+' × '+q;return li}))}
document.getElementById('products').replaceChildren(...PRODUCTS.map((p)=>{const li=document.createElement('li');li.append(p.title+' ₹'+p.price+' ');
const look=document.createElement('button');look.textContent='Look at '+p.title;look.onclick=()=>{fire('product_viewed',{productVariant:variant(p)});say('Looked at '+p.title)};
const add=document.createElement('button');add.textContent='Add '+p.title;add.onclick=()=>{const l=cart.find(x=>x.p===p);if(l)l.q++;else cart.push({p,q:1});draw();
fire('product_added_to_cart',{cartLine:{merchandise:variant(p),quantity:1}});say('Added '+p.title)};li.append(look,add);return li}));
document.getElementById('checkout').onclick=async()=>{checkout=await post('/checkout',{...who(),cart:cart.map(({p,q})=>({id:p.id,q}))});
fire('checkout_contact_info_submitted',{checkout:{token:checkout.token}});say('Details entered at the checkout')};
document.getElementById('buy').onclick=async()=>{await post('/buy',{...who(),token:checkout&&checkout.token,cart:cart.map(({p,q})=>({id:p.id,q}))});
fire('checkout_completed',{checkout:{token:checkout?checkout.token:null}});cart.length=0;checkout=null;draw();say('Bought')};
document.querySelectorAll('[data-skip]').forEach((b)=>{b.onclick=async()=>{await post('/skip',{minutes:Number(b.dataset.skip)});say(b.dataset.skip+' minutes passed')}});
</script></body></html>`;

/** Starts the shop on `port`. `skip(minutes)` is the sandbox's own "time passes". */
export function startSandboxStore({ port, apiPort, domain, secret, site, products, pixelCode, skip }) {
  let id = 880_000;
  let deliveries = 0;
  const webhook = async (topic, body) => {
    const raw = JSON.stringify(body);
    const res = await fetch(`http://127.0.0.1:${apiPort}/api/v1/webhooks/shopify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Shop-Domain': domain,
        'X-Shopify-Topic': topic,
        'X-Shopify-Webhook-Id': `sandbox-${Date.now()}-${(deliveries += 1)}`,
        'X-Shopify-Hmac-Sha256': createHmac('sha256', secret).update(raw).digest('base64'),
      },
      body: raw,
    });
    if (!res.ok) throw new Error(`Sandbox webhook ${topic} answered ${res.status}`);
  };
  const linesOf = (cart) =>
    (cart.length ? cart : [{ id: products[0].id, q: 1 }]).map(({ id: productId, q }) => {
      const product = products.find((item) => item.id === productId);
      return {
        id: (id += 1),
        product_id: product.id,
        variant_id: Number(`${product.id}1`),
        title: product.title,
        quantity: q,
        price: `${product.price}.00`,
      };
    });
  const sum = (lines) => `${lines.reduce((total, line) => total + Number(line.price) * line.quantity, 0)}.00`;
  const actions = {
    async '/checkout'({ name, phone, cart }) {
      const at = new Date().toISOString();
      const lines = linesOf(cart);
      const checkoutId = (id += 1);
      const token = `sandboxtoken${checkoutId}abcdef`;
      await webhook('checkouts/create', {
        id: checkoutId,
        token,
        created_at: at,
        updated_at: at,
        completed_at: null,
        currency: 'INR',
        total_price: sum(lines),
        abandoned_checkout_url: `https://${site}/9/checkouts/ac/${token}/recover?key=sandbox${checkoutId}`,
        phone,
        customer: { first_name: name.split(' ')[0], last_name: name.split(' ').slice(1).join(' '), phone },
        billing_address: { name, phone, city: 'Pune' },
        shipping_address: { name, phone, city: 'Pune' },
        line_items: lines,
      });
      return { token };
    },
    async '/buy'({ name, phone, token, cart }) {
      const at = new Date().toISOString();
      const lines = linesOf(cart);
      const orderId = (id += 1);
      await webhook('orders/create', {
        id: orderId,
        name: `#D${orderId}`,
        order_number: orderId,
        created_at: at,
        processed_at: at,
        updated_at: at,
        financial_status: 'paid',
        current_total_price: sum(lines),
        currency: 'INR',
        checkout_token: token,
        billing_address: { name, phone, city: 'Pune' },
        line_items: lines,
      });
      return {};
    },
    async '/skip'({ minutes }) {
      await skip(Number(minutes));
      return {};
    },
  };
  const server = createServer(async (req, res) => {
    try {
      const action = req.method === 'POST' ? actions[req.url] : null;
      const body = action ? JSON.stringify(await action(await readBody(req))) : page(pixelCode, products);
      res.writeHead(200, { 'Content-Type': action ? 'application/json' : 'text/html; charset=utf-8' });
      res.end(body);
    } catch (error) {
      console.error('[sandbox shop]', error.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end('{}');
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
