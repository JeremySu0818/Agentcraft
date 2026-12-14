import {parseArgs} from 'node:util';
import {init} from '../mindcraft/mindcraft.js';
import {validateField} from '../config/workspace.js';
import {defaults} from '../../settings.js';

const {values} = parseArgs({options:{mindserver_port:{type:'string'},help:{type:'boolean',short:'h'}}});
if (values.help) console.log('node init-mindcraft.js [--mindserver_port PORT]');
else {
    const port=Number(values.mindserver_port ?? defaults().mindserver_port);
    validateField('mindserver_port',port);
    const supervisor=await init(false,port,false);
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>void supervisor.shutdown());
    console.log('Mindcraft initialized with MindServer at localhost:'+port);
}
