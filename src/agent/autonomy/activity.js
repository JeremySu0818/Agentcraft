// Human view only. The JSONL journal remains the canonical replay log.
import {stripVTControlCharacters} from 'node:util';

const clean=value=>stripVTControlCharacters(String(value??''))
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g,' ').trim();
const coordinates=p=>p?[p.x,p.y,p.z].map(n=>Math.floor(n)).join(', '):'';
const statuses={ok:'OK',partial:'PARTIAL',failed:'FAILED',blocked:'BLOCKED',cancelled:'CANCELLED'};
function display(value) {
    if(Array.isArray(value))return value.map(display).join('; ');
    if(value&&typeof value==='object')return Object.entries(value).map(([k,v])=>clean(k)+'='+display(v)).join(' | ');
    return clean(value);
}
function callText(call,compact) {
    const args=Object.entries(call.arguments||{}).map(([key,value])=>{
        if(key.endsWith('_json')&&typeof value==='string') {
            try {
                const records=JSON.parse(value);
                if(compact&&Array.isArray(records))return key.slice(0,-5)+'='+records.length+' items';
                return display(records);
            } catch {}
        }
        return clean(key)+'='+display(value);
    });
    return clean(call.name)+'('+args.join(', ')+')';
}
function output(e,compact) {
    const text=e.result?.text??'';
    if(/^[\[{]/.test(text.trim())) {
        try {
            const data=JSON.parse(text);
            if(compact) {
                if(e.name==='readMission')return 'Read page '+data.page+' / '+data.pages;
                if(Array.isArray(data.records))return 'Read '+data.records.length+' of '+data.total;
                if(Array.isArray(data.steps)||Array.isArray(data.next))return 'Plan updated: '+data.total+' step(s)';
                if(text.length>700)return 'Full output in activity.log ('+text.length+' chars)';
            }
            return display(data);
        } catch {}
    }
    return clean(text);
}
export function activityLines(e,{compact=false}={}) {
    const time=new Date(e.at).toTimeString().slice(0,8);
    const lines=[];
    const add=(tag,text)=>{if(clean(text))lines.push(time+'  '+tag+'  '+clean(text));};
    // Older mining events stored the block type in the event type field.
    const type=e.broken!=null&&e.message?'mining_progress':e.type;
    switch(type) {
        case 'chat_request': add(e.source||'Player',e.message);break;
        case 'chat_response':
        case 'model_response': {
            add(clean(e.agent||'Agent'),e.text);
            const calls=e.calls||[];
            calls.forEach((c,i)=>add(i?'DEFERRED':'TOOL',callText(c,compact)));
            break;
        }
        case 'tool_result': {
            const label=statuses[e.result.status]||e.result.status;
            add(label,e.name+'  '+output(e,compact));
            break;
        }
        case 'spawn': add('SPAWN',e.state.dimension+' ('+coordinates(e.state.position)+')');break;
        case 'mission_created': add('MISSION','Created new mission');break;
        case 'mission_resumed': add('RESUME','Mission resumed');break;
        case 'mission_cancelled': add('CANCEL',e.reason);break;
        case 'mission_paused': case 'mission_interrupted': add('INTERRUPT',e.reason||type);break;
        case 'mission_completed': add('MISSION','Completed');break;
        case 'plan_updated': add('PLAN','Updated ('+(e.total??0)+' steps)');break;
        case 'world_event': add('EVENT',e.note);break;
        case 'chat_error': case 'runtime_error': add('ERROR',e.error);break;
        case 'inventory_storage': add('STORAGE',e.dimension+' ('+coordinates(e.position)+') '+display(e.contents));break;
        case 'portal_material_progress':
            add('PORTAL',e.phase+' obsidian='+(e.inventory?.obsidian||0)+
                (e.gained!=null?' gained='+e.gained:'')+
                (e.target?' ('+coordinates(e.target)+')':'')+(e.actual?' result='+e.actual:''));
            break;
        case 'mining_progress':
            if(!compact||/failed|Cannot reach/i.test(e.message))add('MINING',e.message+' ('+coordinates(e.position)+')');
            break;
        case 'mining_gain': add('GAIN',e.block+' total='+e.amount);break;
        case 'mining_stalled': add('STALLED',e.block+' skipping ('+coordinates(e.target)+')');break;
        default:
            if(e.amount!=null&&e.position)add('GAIN',e.type+' total='+e.amount);
    }
    return lines;
}
