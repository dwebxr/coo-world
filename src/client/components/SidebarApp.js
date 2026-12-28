import { css } from '@firebolt-dev/css'
import {
  BoxIcon,
  ChevronsUpDownIcon,
  DownloadIcon,
  LoaderPinwheelIcon,
  OctagonXIcon,
  PinIcon,
  SparkleIcon,
  Trash2Icon,
} from 'lucide-react'
import { cls } from './cls'
import { useEffect, useState } from 'react'
import { FieldVec3 } from './Fields'
import { useHintProps } from './Hint'
import { downloadFile } from '../../core/extras/downloadFile'
import { exportApp } from '../../core/extras/appTools'
import { hashFile } from '../../core/utils-client'
import { isBoolean } from 'lodash-es'
import { DEG2RAD, RAD2DEG } from '../../core/extras/general'
import * as THREE from '../../core/extras/three'
import { toText } from '../../core/extras/scriptText'
import { setDebugGlobal } from '../../core/extras/debugGlobals'
import { fieldValues } from '../../core/extras/appFields'
import { guardTransform } from '../../core/nodes/Node'
import { Pane } from './SidebarPane'
import { AppFields } from './SidebarAppFields'

const e1 = new THREE.Euler(0, 0, 0, 'YXZ')

const q1 = new THREE.Quaternion()

const extToType = {
  glb: 'model',
  vrm: 'avatar',
}

const allowedModels = ['glb', 'vrm']

let showTransforms = false

export function App({ world, hidden }) {
  const downloadHintProps = useHintProps('Download this app')
  const changeModelHintProps = useHintProps('Change this apps base model')
  const deleteHintProps = useHintProps('Delete this app')
  const disableHintProps = useHintProps('Disable this app so that it is no longer active in the world.')
  const pinHintProps = useHintProps("Pin this app so it can't accidentally be moved.")
  const preloadHintProps = useHintProps('Preload this app before entering the world.')
  const uniqueHintProps = useHintProps('Make this app unique so that new duplicates are not linked to this one.')
  const app = world.ui.state.app
  const [pinned, setPinned] = useState(app.data.pinned)
  const [transforms, setTransforms] = useState(showTransforms)
  const [blueprint, setBlueprint] = useState(app.blueprint)
  useEffect(() => {
    showTransforms = transforms
  }, [transforms])
  useEffect(() => {
    setDebugGlobal('app', app)
    const onModify = bp => {
      if (bp.id === blueprint.id) setBlueprint(bp)
    }
    world.blueprints.on('modify', onModify)
    return () => {
      world.blueprints.off('modify', onModify)
    }
  }, [])
  const frozen = blueprint.frozen // TODO: disable code editor, model change, metadata editing, flag editing etc
  const download = async () => {
    try {
      // the file carries the values the sidebar shows: set props plus each field's initial for the unset ones
      const file = await exportApp(
        { ...app.blueprint, props: fieldValues(app.fields, app.blueprint.props) },
        world.loader.loadFile
      )
      downloadFile(file)
    } catch (err) {
      console.error(err)
    }
  }
  const changeModel = async file => {
    if (!file) return
    const ext = file.name.split('.').pop().toLowerCase()
    if (!allowedModels.includes(ext)) return
    // immutable hash the file
    const hash = await hashFile(file)
    // use hash as glb filename
    const filename = `${hash}.${ext}`
    // canonical url to this file
    const url = `asset://${filename}`
    const version = blueprint.version + 1
    const change = world.blueprints.preflight({ id: blueprint.id, version, model: url })
    if (!change) return
    // cache file locally so this client can insta-load it
    const type = extToType[ext]
    world.loader.insert(type, url, file)
    // update blueprint locally (also rebuilds apps)
    world.blueprints.modify(change)
    const applied = world.blueprints.get(blueprint.id)
    // upload model
    try {
      await world.network.upload(file)
    } catch (err) {
      console.error(err)
      world.emit('toast', err.message)
      // nothing reached the server: put the blueprint back, unless another change already replaced the one we set
      if (world.blueprints.get(blueprint.id) === applied) {
        world.blueprints.modify({ id: blueprint.id, version: blueprint.version, model: blueprint.model })
      }
      return
    }
    // broadcast blueprint change to server + other clients
    world.network.send('blueprintModified', change)
  }
  const toggleKey = async (key, value) => {
    value = isBoolean(value) ? value : !blueprint[key]
    if (blueprint[key] === value) return
    const version = blueprint.version + 1
    return world.blueprints.modify({ id: blueprint.id, version, [key]: value }, true)
  }
  const togglePinned = () => {
    const pinned = !app.data.pinned
    app.data.pinned = pinned
    world.network.send('entityModified', { id: app.data.id, pinned })
    setPinned(pinned)
  }
  return (
    <Pane hidden={hidden}>
      <div
        className='app'
        css={css`
          background: rgba(11, 10, 21, 0.9);
          border: 1px solid rgba(255, 255, 255, 0.05);
          border-radius: 1.375rem;
          display: flex;
          flex-direction: column;
          min-height: 1rem;
          .app-head {
            height: 3.125rem;
            padding: 0 1rem;
            border-bottom: 1px solid rgba(255, 255, 255, 0.05);
            display: flex;
            align-items: center;
          }
          .app-title {
            flex: 1;
            font-weight: 500;
            font-size: 1rem;
            line-height: 1;
            white-space: nowrap;
            text-overflow: ellipsis;
            overflow: hidden;
          }
          .app-btn {
            width: 2rem;
            height: 2rem;
            display: flex;
            align-items: center;
            justify-content: center;
            color: rgba(255, 255, 255, 0.8);
            &:hover {
              cursor: pointer;
              color: white;
            }
          }
          .app-toggles {
            padding: 0.5rem 1.4rem;
            border-bottom: 1px solid rgba(255, 255, 255, 0.05);
            display: flex;
            align-items: center;
            justify-content: space-between;
          }
          .app-toggle {
            width: 2rem;
            height: 2rem;
            display: flex;
            align-items: center;
            justify-content: center;
            color: #6f7289;
            &:hover:not(.disabled) {
              cursor: pointer;
            }
            &.active {
              color: white;
            }
            &.disabled {
              color: #434556;
            }
          }
          .app-transforms {
            border-bottom: 1px solid rgba(255, 255, 255, 0.05);
          }
          .app-transforms-btn {
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 0.4rem;
            &:hover {
              cursor: pointer;
            }
          }
          .app-content {
            flex: 1;
            overflow-y: auto;
          }
        `}
      >
        <div className='app-head'>
          <div className='app-title'>{toText(app.blueprint.name)}</div>
          <div className='app-btn' onClick={download} {...downloadHintProps}>
            <DownloadIcon size='1.125rem' />
          </div>
          {!frozen && (
            <AppModelBtn world={world} value={blueprint.model} onChange={changeModel}>
              <div className='app-btn' {...changeModelHintProps}>
                <BoxIcon size='1.125rem' />
              </div>
            </AppModelBtn>
          )}
          {!blueprint.scene && (
            <div
              className='app-btn'
              onClick={() => {
                world.ui.setApp(null)
                app.destroy(true)
              }}
              {...deleteHintProps}
            >
              <Trash2Icon size='1.125rem' />
            </div>
          )}
        </div>
        {!blueprint.scene && (
          <div className='app-toggles'>
            <div
              className={cls('app-toggle', { active: blueprint.disabled })}
              onClick={() => toggleKey('disabled')}
              {...disableHintProps}
            >
              <OctagonXIcon size='1.125rem' />
              {/* {blueprint.disabled ? <SquareIcon size='1.125rem' /> : <SquareCheckBigIcon size='1.125rem' />} */}
            </div>
            <div className={cls('app-toggle', { active: pinned })} onClick={() => togglePinned()} {...pinHintProps}>
              <PinIcon size='1.125rem' />
            </div>
            <div
              className={cls('app-toggle', { active: blueprint.preload })}
              onClick={() => toggleKey('preload')}
              {...preloadHintProps}
            >
              <LoaderPinwheelIcon size='1.125rem' />
            </div>
            <div
              className={cls('app-toggle', { active: blueprint.unique })}
              onClick={() => toggleKey('unique')}
              {...uniqueHintProps}
            >
              <SparkleIcon size='1.125rem' />
            </div>
          </div>
        )}
        <div className='app-content noscrollbar'>
          {!blueprint.scene && (
            <div className='app-transforms'>
              <div className='app-transforms-btn' onClick={() => setTransforms(!transforms)}>
                <ChevronsUpDownIcon size='1rem' />
              </div>
              {transforms && <AppTransformFields app={app} />}
            </div>
          )}
          <AppFields world={world} app={app} blueprint={blueprint} />
        </div>
      </div>
    </Pane>
  )
}

function AppTransformFields({ app }) {
  // (the root's transform is the app's own: its components are read through the guard, Node.js)
  guardTransform(app.root)
  const [position, setPosition] = useState(app.root.position.toArray())
  const [rotation, setRotation] = useState(app.root.rotation.toArray().map(n => n * RAD2DEG))
  const [scale, setScale] = useState(app.root.scale.toArray())
  return (
    <>
      <FieldVec3
        label='Position'
        dp={2}
        smallStep={0.01}
        step={0.1}
        bigStep={1}
        value={position}
        onChange={value => {
          setPosition(value)
          app.modify({ position: value })
          app.world.network.send('entityModified', {
            id: app.data.id,
            position: value,
          })
        }}
      />
      <FieldVec3
        label='Rotation'
        dp={2}
        smallStep={0.1}
        step={1}
        bigStep={5}
        value={rotation}
        onChange={value => {
          setRotation(value)
          value = q1.setFromEuler(e1.fromArray(value.map(n => n * DEG2RAD))).toArray()
          app.modify({ quaternion: value })
          app.world.network.send('entityModified', {
            id: app.data.id,
            quaternion: value,
          })
        }}
      />
      <FieldVec3
        label='Scale'
        dp={2}
        smallStep={0.01}
        step={0.1}
        bigStep={1}
        value={scale}
        onChange={value => {
          setScale(value)
          app.modify({ scale: value })
          app.world.network.send('entityModified', {
            id: app.data.id,
            scale: value,
          })
        }}
      />
    </>
  )
}

// todo: blueprint models need migrating to file object format so
// we can replace needing this and instead use MenuItemFile, but
// that will also somehow need to support both model and avatar kinds.
function AppModelBtn({ world, value, onChange, children }) {
  const [key, setKey] = useState(0)
  const handleDownload = async e => {
    if (e.shiftKey) {
      e.preventDefault()
      // a file the loader no longer keeps is downloaded again
      const file = world.loader.getFile(value) || (await world.loader.loadFile(value).catch(err => console.error(err)))
      if (!file) return
      downloadFile(file)
    }
  }
  const handleChange = e => {
    setKey(n => n + 1)
    onChange(e.target.files[0])
  }
  return (
    <label
      className='appmodelbtn'
      css={css`
        overflow: hidden;
        input {
          position: absolute;
          top: -9999px;
        }
      `}
      onClick={handleDownload}
    >
      <input key={key} type='file' accept='.glb,.vrm' onChange={handleChange} />
      {children}
    </label>
  )
}
