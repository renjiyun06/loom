'use strict';
const StudioDrawing = (() => {
  const paper=new THREE.Color('#efe7d6');
  function material(base,style){
    const pencil=style==='pencil';
    const color=pencil?paper.clone():base.color.clone().lerp(paper,base.userData.pigment ? .06 : .47);
    const result=new THREE.MeshBasicMaterial({color,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1});
    const etched=!pencil && base.userData.pigment;
    result.customProgramCacheKey=()=>etched ? style+'-ink' : style;
    result.onBeforeCompile=shader=>{
      shader.vertexShader='varying vec3 sheetPoint; varying float sheetLight;\n'+shader.vertexShader;
      shader.vertexShader=shader.vertexShader.replace('#include <project_vertex>',`#include <project_vertex>
        vec4 sheetWorld=vec4(transformed,1.);
        #ifdef USE_INSTANCING
          sheetWorld=instanceMatrix*sheetWorld;
        #endif
        sheetPoint=(modelMatrix*sheetWorld).xyz;
        vec3 sheetNormal=normalize(normalMatrix*normal);
        sheetLight=clamp(dot(sheetNormal,normalize(mat3(viewMatrix)*vec3(-.5,.85,.35))),0.,1.);`);
      shader.fragmentShader=`varying vec3 sheetPoint; varying float sheetLight;
        float grain(vec3 p){p=fract(p*.31831+vec3(.21,.47,.71));p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
        float blot(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
          return mix(mix(mix(grain(i),grain(i+vec3(1,0,0)),f.x),mix(grain(i+vec3(0,1,0)),grain(i+vec3(1,1,0)),f.x),f.y),
                     mix(mix(grain(i+vec3(0,0,1)),grain(i+vec3(1,0,1)),f.x),mix(grain(i+vec3(0,1,1)),grain(i+vec3(1)),f.x),f.y),f.z);}
        `+shader.fragmentShader;
      const finish=pencil?`
        float grainy=blot(sheetPoint*15.);
        float phase=dot(sheetPoint,vec3(3.3,5.7,4.1))+.10*blot(sheetPoint*2.);
        float gap=abs(fract(phase)-.5);
        float aa=max(.012,fwidth(phase)*.65);
        float hatch=1.-smoothstep(.035-aa,.035+aa,gap);
        float shade=(1.-sheetLight)*(.13+.29*hatch)+.08*grainy;
        outgoingLight=mix(diffuse,vec3(.14,.125,.10),shade);`:`
        float pool=blot(sheetPoint*1.3)*.68+blot(sheetPoint*5.)*.32;
        float pigment=floor((sheetLight*.65+pool*.35)*5.)/5.;
        outgoingLight=diffuseColor.rgb*(.70+.22*pigment+.16*pool)+vec3(.035*pool);`;
      const ink=etched?`
        float stroke=dot(sheetPoint,vec3(9.8,12.6,6.3))+.12*blot(sheetPoint*4.);
        float lineWidth=max(.018,fwidth(stroke)*.64);
        float hatch=1.-smoothstep(.065-lineWidth,.065+lineWidth,abs(fract(stroke)-.5));
        outgoingLight*=1.-.25*hatch*(1.-sheetLight)*smoothstep(.24,.70,pool);
      `:'';
      shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',finish+ink+'\n#include <opaque_fragment>');
    };
    return result;
  }
  // Each nib paints a ribbon on the actual drawing plane. Vertex count follows the timeline.
  function ribbon(stroke){
    const pencil=stroke.brush==='pencil',wash=stroke.brush==='wash';
    const bands=pencil?3:1,verticesPerSegment=bands*6;
    const pigment=new THREE.Color(stroke.color);
    const mat=new THREE.MeshBasicMaterial({color:pigment,side:THREE.DoubleSide,transparent:true,
      opacity:wash?.43:pencil?.74:.96,depthTest:false,depthWrite:false,fog:false});
    const mesh=new THREE.Mesh(new THREE.BufferGeometry(),mat);mesh.frustumCulled=false;mesh.renderOrder=13;
    const normal=new THREE.Vector3().fromArray(stroke.normal || [0,1,0]).normalize();
    const a=new THREE.Vector3(),b=new THREE.Vector3(),side=new THREE.Vector3(),prevSide=new THREE.Vector3();
    const width=(stroke.width || .08)*(wash?2.5:pencil?.65:1);
    let capacity=0,done=0,buffer;
    const pressure=i=>stroke.pressure?.[i] ?? .5;
    const wobble=(i,k)=>Math.sin((i+1)*19.3+k*47.8)*.11;
    function update(count){
      const segments=stroke.points.length/3-1;
      if(segments>capacity){
        capacity=2**Math.ceil(Math.log2(Math.max(32,segments)));
        mesh.geometry.dispose();mesh.geometry=new THREE.BufferGeometry();
        buffer=new THREE.BufferAttribute(new Float32Array(capacity*verticesPerSegment*3),3);
        mesh.geometry.setAttribute('position',buffer);done=0;
      }
      for(let i=done;i<segments;i++){
        a.fromArray(stroke.points,i*3);b.fromArray(stroke.points,(i+1)*3);
        side.subVectors(b,a).cross(normal).normalize();if(!i)prevSide.copy(side);
        for(let k=0;k<bands;k++){
          const extent=pencil?.21:1,shift=pencil?(k-1)*.79:0;
          let index=(i*verticesPerSegment+k*6)*3;
          for(const [end,sign] of [[0,-1],[0,1],[1,-1],[1,-1],[0,1],[1,1]]){
            const j=i+end,point=end?b:a,axis=end?side:prevSide;
            const taper=stroke.brush==='ink'?Math.min(1,.37+j*.24):1;
            const size=width*(.25+pressure(j)*1.35)*taper;
            const offset=size*(shift+sign*extent+(pencil?wobble(j,k):0));
            buffer.array[index++]=point.x+axis.x*offset;
            buffer.array[index++]=point.y+axis.y*offset;
            buffer.array[index++]=point.z+axis.z*offset;
          }
        }
        prevSide.copy(side);
      }
      if(segments>done){buffer.needsUpdate=true;done=segments;}
      mesh.geometry.setDrawRange(0,Math.max(0,count-1)*verticesPerSegment);
    }
    return {mesh,update};
  }
  return {material,ribbon};
})();
